import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { NextRequest } from "next/server";
import { authDb, type MemberRole } from "@dep/db";
import { adminPrisma } from "@dep/db/admin";
import type { Claim } from "@dep/db/worker";
import { deleteKey, documentKey, putFile, tenantKey } from "@dep/storage";
import { POST as signInRoute } from "../app/api/auth/sign-in/route";
import { createCompany } from "../lib/company";
import { deleteDocumentRows } from "../lib/documents";
import { acceptInvitation, createInvitation } from "../lib/team";

/** Set when the attack tests run against a site that is really running. Then its own files and settings are used. */
export const RUNNING_SITE = process.env.ATTACK_URL;
if (!RUNNING_SITE) {
  process.env.STORAGE_DIR = mkdtempSync(path.join(os.tmpdir(), "invoice-inbox-test-"));
  process.env.AUTH_SECRET ??= "test-secret-that-is-long-enough-123456";
  process.env.APP_URL = "http://localhost:3000";
}

export const ORIGIN = new URL(process.env.APP_URL ?? "").origin;
export const PASSWORD = "correct horse battery staple";

export interface Person {
  userId: string;
  email: string;
  cookie: string;
}

export interface Company {
  tenantId: string;
  name: string;
  owner: Person;
  reviewer: Person;
}

let ip = 0;
/** A fresh address per request, so tests about something else never hit a rate limit. */
export function nextIp(): string {
  ip += 1;
  return `10.${(ip >> 16) & 255}.${(ip >> 8) & 255}.${ip & 255}`;
}

export function request(
  url: string,
  options: { method?: string; cookie?: string; json?: unknown; form?: FormData; origin?: string | null; ip?: string } = {},
): NextRequest {
  const { method = "GET", cookie, json, form, origin = ORIGIN, ip: from = nextIp() } = options;
  const headers = new Headers({ "x-forwarded-for": from });
  if (origin) headers.set("origin", origin);
  if (cookie) headers.set("cookie", cookie);
  let body: BodyInit | undefined;
  if (form) {
    body = form;
    headers.set("content-length", "2000");
  } else if (json !== undefined) {
    body = JSON.stringify(json);
    headers.set("content-type", "application/json");
  }
  return new NextRequest(`${ORIGIN}${url}`, { method, headers, body });
}

/** Next.js gives a route without [id] folders no params at all, whatever its types say. */
export const noParams = { params: Promise.resolve(undefined as unknown as Record<string, string>) };

export function cookiesFrom(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

export async function signIn(email: string, password = PASSWORD): Promise<Response> {
  return signInRoute(request("/api/auth/sign-in", { method: "POST", json: { email, password } }), noParams);
}

export async function addPerson(tenantId: string, companyName: string, role: MemberRole): Promise<Person> {
  const email = `${role.toLowerCase()}-${randomUUID()}@example.test`;
  const { url } = await createInvitation({ tenantId, companyName, email, role, invitedById: null });
  await acceptInvitation({ token: url.split("#")[1] ?? "", name: role, password: PASSWORD });
  const user = await authDb().user.findUniqueOrThrow({ where: { email } });
  return { userId: user.id, email, cookie: cookiesFrom(await signIn(email)) };
}

export async function makeCompany(name: string): Promise<Company> {
  const { tenantId } = await createCompany(name);
  const [owner, reviewer] = await Promise.all([addPerson(tenantId, name, "OWNER"), addPerson(tenantId, name, "REVIEWER")]);
  return { tenantId, name, owner, reviewer };
}

/** What `pnpm admin:add` does. */
export async function makeOperator(person: Person): Promise<void> {
  await adminPrisma.operator.create({ data: { userId: person.userId } });
}

export function pngBytes(width = 40, height = 20): Buffer {
  return createCanvas(width, height).toBuffer("image/png");
}

export interface SeededDocument {
  documentId: string;
  pageId: string;
  totalId: string;
  vendorId: string;
  lineValueId: string;
}

/** A document as the worker leaves it. `marker` goes into every text value so a leak is easy to spot. */
export async function seedDocument(
  tenantId: string,
  marker: string,
  options: { status?: "NEEDS_REVIEW" | "APPROVED"; values?: Record<string, string | null> } = {},
): Promise<SeededDocument> {
  const { status = "NEEDS_REVIEW", values: given } = options;
  const values: Record<string, string | null> = given ?? {
    vendor_name: `${marker} Ltd`,
    invoice_number: `${marker}-1`,
    subtotal: "100.00",
    tax_amount: "10.00",
    total_amount: "110.00",
  };
  const version = await adminPrisma.schemaVersion.findFirstOrThrow({
    where: { tenantId, isActive: true },
    include: { fields: true, schema: true },
  });
  const documentId = randomUUID();
  const folder = documentKey(tenantId, documentId);
  await putFile(`${folder}/original.png`, pngBytes());
  await putFile(`${folder}/pages/page-1.png`, pngBytes());

  const document = await adminPrisma.document.create({
    data: {
      id: documentId,
      tenantId,
      documentTypeId: version.schema.documentTypeId,
      originalFilename: `${marker}.png`,
      storageUri: `${folder}/original.png`,
      mimeType: "image/png",
      status,
      pageCount: 1,
      pages: { create: { tenantId, pageNumber: 1, width: 40, height: 20, imageUri: `${folder}/pages/page-1.png` } },
    },
    include: { pages: true },
  });
  const pageId = document.pages[0]?.id ?? "";
  const extraction = await adminPrisma.extraction.create({
    data: { tenantId, documentId, schemaVersionId: version.id, status },
  });
  const ids: Record<string, string> = {};
  for (const field of version.fields.filter((f) => !f.isLineItem)) {
    const value = values[field.key] ?? null;
    const row = await adminPrisma.extractionField.create({
      data: {
        tenantId,
        extractionId: extraction.id,
        fieldId: field.id,
        value,
        normalizedValue: value,
        confidence: 1,
        grounded: value !== null,
        pageId,
        bboxX: 1,
        bboxY: 1,
        bboxWidth: 10,
        bboxHeight: 5,
      },
    });
    ids[field.key] = row.id;
  }
  const line = await adminPrisma.extractionLineItem.create({ data: { tenantId, extractionId: extraction.id, rowIndex: 0, pageId } });
  for (const field of version.fields.filter((f) => f.isLineItem)) {
    const value = field.key === "description" ? `${marker} widget` : field.key === "amount" ? "100.00" : null;
    const row = await adminPrisma.extractionLineItemValue.create({
      data: { tenantId, lineItemId: line.id, fieldId: field.id, value, normalizedValue: value },
    });
    ids[`line.${field.key}`] = row.id;
  }
  await adminPrisma.reviewItem.create({
    data: { tenantId, extractionId: extraction.id, status: status === "APPROVED" ? "DONE" : "PENDING" },
  });
  return {
    documentId,
    pageId,
    totalId: ids.total_amount ?? "",
    vendorId: ids.vendor_name ?? "",
    lineValueId: ids["line.description"] ?? "",
  };
}

/** Takes one specific document the way claimDocument does, without touching other tests' documents. */
export async function claimFor(id: string, attempts = 1): Promise<Claim> {
  const token = randomUUID();
  const { tenantId } = await adminPrisma.document.update({
    where: { id },
    data: { claimToken: token, claimedUntil: new Date(Date.now() + 60_000), attempts },
  });
  return { id, tenantId, attempts, token };
}

/** Stores a file and its row as the upload route does. */
export async function uploadFor(tenantId: string, bytes: Buffer, uploadedAt = new Date()): Promise<string> {
  const type = await adminPrisma.documentType.findUniqueOrThrow({ where: { key: "invoice" } });
  const id = randomUUID();
  const storageUri = `${documentKey(tenantId, id)}/original.pdf`;
  await putFile(storageUri, bytes);
  await adminPrisma.document.create({
    data: { id, tenantId, documentTypeId: type.id, originalFilename: "x.pdf", storageUri, mimeType: "application/pdf", uploadedAt },
  });
  return id;
}

/** Everything stored about a company, in rows and in files. Used to prove that an attack changed nothing. */
export async function snapshot(tenantId: string): Promise<string> {
  const tables = await adminPrisma.$queryRaw<Array<{ table_name: string }>>`
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'tenant_id' ORDER BY table_name`;
  const parts: string[] = [];
  for (const { table_name } of tables) {
    const rows = await adminPrisma.$queryRawUnsafe<unknown[]>(
      `SELECT row_to_json(t)::text AS row FROM "${table_name}" t WHERE tenant_id = $1 ORDER BY 1`,
      tenantId,
    );
    parts.push(`${table_name}:${JSON.stringify(rows)}`);
  }
  parts.push(JSON.stringify(await adminPrisma.tenant.findUnique({ where: { id: tenantId } })));
  for (const file of await filesOf(tenantId)) {
    parts.push(`${file}:${createHash("sha256").update(await readFile(file)).digest("hex")}`);
  }
  return parts.join("\n");
}

export async function filesOf(tenantId: string): Promise<string[]> {
  const folder = path.join(process.env.STORAGE_DIR ?? "", "tenants", tenantId);
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
    .sort();
}

export async function removeCompany(tenantId: string): Promise<void> {
  const documents = await adminPrisma.document.findMany({ where: { tenantId }, select: { id: true } });
  await deleteDocumentRows(
    adminPrisma,
    documents.map((d) => d.id),
  );
  await adminPrisma.auditEvent.deleteMany({ where: { tenantId } });
  await adminPrisma.aiSpending.deleteMany({ where: { tenantId } });
  await adminPrisma.user.deleteMany({ where: { membership: { tenantId } } });
  await adminPrisma.field.deleteMany({ where: { tenantId } });
  await adminPrisma.schemaVersion.deleteMany({ where: { tenantId } });
  await adminPrisma.schema.deleteMany({ where: { tenantId } });
  await adminPrisma.tenant.deleteMany({ where: { id: tenantId } });
  await deleteKey(tenantKey(tenantId));
}

export async function closeAll(): Promise<void> {
  if (!RUNNING_SITE) await rm(process.env.STORAGE_DIR ?? "", { recursive: true, force: true });
  await adminPrisma.$disconnect();
}
