import { adminPrisma } from "@dep/db/admin";
import { createSchema, INVOICE_FIELDS } from "@dep/schema";

/** Not an upsert: on an empty database, two of those at the same moment both insert, and one fails. */
export async function ensureDocumentType(key: string, label: string): Promise<string> {
  await adminPrisma.documentType.createMany({ data: [{ key, label }], skipDuplicates: true });
  return (await adminPrisma.documentType.findUniqueOrThrow({ where: { key } })).id;
}

/**
 * Creates a company with the invoice schema. Uses the admin connection, so it is
 * only for operator scripts and tests: no web route may import this file.
 */
export async function createCompany(name: string): Promise<{ tenantId: string }> {
  const documentTypeId = await ensureDocumentType("invoice", "Invoice");
  const tenant = await adminPrisma.tenant.create({ data: { name } });
  await createSchema({ tenantId: tenant.id, documentTypeId, name: "Invoice", fields: INVOICE_FIELDS });
  return { tenantId: tenant.id };
}
