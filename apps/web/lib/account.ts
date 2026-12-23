import { Readable } from "node:stream";
import path from "node:path";
import { authDb, withTenant } from "@dep/db";
import { recordAudit } from "@dep/review";
import { deleteKey, documentKey, getFile, tenantKey } from "@dep/storage";
import { getAuth } from "./auth";
import { deleteDocumentRows, getDocumentDetail } from "./documents";
import { ApiError } from "./http";
import { logInfo } from "./log";
import { zip, ZIP_MAX_BYTES, ZIP_MAX_FILES, type ZipEntry } from "./zip";

/** What an owner can do with the company as a whole. */

export async function renameCompany(input: { tenantId: string; name: string; renamedBy: string }): Promise<void> {
  const { tenantId, name, renamedBy } = input;
  await authDb().tenant.update({ where: { id: tenantId }, data: { name } });
  await withTenant(tenantId, (tx) => recordAudit(tx, { tenantId, action: "company.renamed", actor: renamedBy }));
}

export async function exportAccount(input: { tenantId: string; exportedBy: string }): Promise<ReadableStream<Uint8Array>> {
  const { tenantId, exportedBy } = input;
  const size = await withTenant(tenantId, (tx) => tx.document.aggregate({ _sum: { sizeBytes: true }, _count: true }));
  if ((size._sum.sizeBytes ?? 0) > ZIP_MAX_BYTES || size._count > ZIP_MAX_FILES) {
    throw new ApiError(413, "Your account is too large for one download. Contact support and we will prepare it for you.");
  }
  await withTenant(tenantId, (tx) => recordAudit(tx, { tenantId, action: "account.exported", actor: exportedBy }));
  return Readable.toWeb(Readable.from(zip(accountFiles(tenantId)))) as ReadableStream<Uint8Array>;
}

const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2));

async function* accountFiles(tenantId: string): AsyncGenerator<ZipEntry> {
  const [team, history, documents] = await Promise.all([
    authDb().membership.findMany({ where: { tenantId }, include: { user: true }, orderBy: { createdAt: "asc" } }),
    withTenant(tenantId, (tx) => tx.auditEvent.findMany({ orderBy: { createdAt: "asc" } })),
    withTenant(tenantId, (tx) =>
      tx.document.findMany({ orderBy: [{ uploadedAt: "asc" }, { id: "asc" }], select: { id: true, storageUri: true } }),
    ),
  ]);
  yield { name: "team.json", data: json(team.map((m) => ({ name: m.user.name, email: m.user.email, role: m.role }))) };
  yield {
    name: "history.json",
    data: json(history.map(({ action, actor, documentId, detail, createdAt }) => ({ at: createdAt, action, actor, documentId, detail }))),
  };
  for (const { id, storageUri } of documents) {
    const detail = await getDocumentDetail(tenantId, id);
    if (!detail) continue; // deleted since the list was made
    const corrections = await withTenant(tenantId, (tx) =>
      tx.correction.findMany({ where: { reviewItem: { extraction: { documentId: id } } }, orderBy: { correctedAt: "asc" } }),
    );
    yield {
      name: `invoices/${id}/invoice.json`,
      data: json({
        ...detail,
        corrections: corrections.map((c) => ({
          valueId: c.extractionFieldId ?? c.lineItemValueId,
          from: c.originalValue,
          to: c.correctedValue,
          by: c.correctedBy,
          at: c.correctedAt,
        })),
      }),
    };
    const original = await getFile(storageUri).catch(() => null);
    if (original) yield { name: `invoices/${id}/original${path.extname(storageUri)}`, data: original };
  }
}

/**
 * Removes every invoice, file, person and record of a company. People go last,
 * so if anything fails the owner is still signed in and can run it again.
 * What the AI cost stays, under an id that no longer points to anyone.
 */
export async function deleteAccount(input: {
  tenantId: string;
  userId: string;
  companyName: string;
  password: string;
}): Promise<void> {
  const { tenantId, userId } = input;
  const [tenant, account] = await Promise.all([
    authDb().tenant.findUniqueOrThrow({ where: { id: tenantId } }),
    authDb().account.findFirst({ where: { userId, providerId: "credential" } }),
  ]);
  if (input.companyName.trim() !== tenant.name) throw new ApiError(400, "The company name does not match.");
  const { password } = await getAuth().$context;
  if (!account?.password || !(await password.verify({ hash: account.password, password: input.password }))) {
    throw new ApiError(400, "The password is not right.");
  }

  // Small steps instead of one long one. Repeats until nothing is left, because a colleague may still be uploading.
  for (;;) {
    const deleted = await withTenant(tenantId, async (tx) => {
      const batch = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM documents ORDER BY id LIMIT 20 FOR UPDATE`;
      const ids = batch.map((d) => d.id);
      for (const id of ids) await deleteKey(documentKey(tenantId, id));
      await deleteDocumentRows(tx, ids);
      return ids.length;
    });
    if (deleted === 0) break;
  }
  await withTenant(tenantId, async (tx) => {
    await tx.field.deleteMany();
    await tx.schemaVersion.deleteMany();
    await tx.schema.deleteMany();
    await tx.auditEvent.deleteMany();
  });
  await deleteKey(tenantKey(tenantId));
  await authDb().$transaction(async (tx) => {
    await tx.user.deleteMany({ where: { membership: { tenantId } } });
    await tx.tenant.delete({ where: { id: tenantId } }); // takes invitations and memberships with it
  });
  logInfo("account.deleted", { company: tenantId });
}
