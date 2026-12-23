import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { withTenant, type DocumentStatus, type Prisma, type TenantScopedClient } from "@dep/db";
import { findDuplicates, recordAudit, type Duplicate } from "@dep/review";
import { deleteKey, documentKey, putFile, storageKey, StoragePathError } from "@dep/storage";
import { STATUS_GROUPS, statusesIn, type StatusGroup } from "./display";
import type { SniffedFile } from "./upload";

const INVOICE = "invoice";

/** Saves the file first, so a document row never points at a file that is not there yet. */
export async function createDocument(input: {
  tenantId: string;
  uploadedBy: string;
  fileName: string;
  bytes: Buffer;
  file: Extract<SniffedFile, { ok: true }>;
  /** The person was told that this exact file is already here, and wants it anyway. */
  allowDuplicate: boolean;
}): Promise<{ ok: true; id: string } | { ok: false; duplicateOf: { id: string; fileName: string } }> {
  const { tenantId, uploadedBy, fileName, bytes, file } = input;
  const contentHash = createHash("sha256").update(bytes).digest("hex");
  const earlier = await withTenant(tenantId, (tx) =>
    tx.document.findFirst({ where: { contentHash, status: { not: "FAILED" } }, orderBy: { uploadedAt: "asc" } }),
  );
  if (earlier && !input.allowDuplicate) {
    return { ok: false, duplicateOf: { id: earlier.id, fileName: earlier.originalFilename } };
  }
  const id = randomUUID();
  const key = path.join(documentKey(tenantId, id), `original.${file.extension}`);
  await putFile(key, bytes);
  try {
    await withTenant(tenantId, async (tx) => {
      const type = await tx.documentType.findUniqueOrThrow({ where: { key: INVOICE } });
      await tx.document.create({
        data: {
          id,
          tenantId,
          documentTypeId: type.id,
          originalFilename: fileName,
          storageUri: key,
          mimeType: file.mimeType,
          sizeBytes: bytes.length,
          uploadedBy,
          contentHash,
        },
      });
      await recordAudit(tx, {
        tenantId,
        action: "document.uploaded",
        actor: uploadedBy,
        documentId: id,
        ...(earlier ? { detail: { duplicateAllowed: earlier.id } } : {}),
      });
    });
  } catch (err) {
    await deleteKey(documentKey(tenantId, id));
    throw err;
  }
  return { ok: true, id };
}

/** Puts a file that could not be read back in line, with a fresh set of tries. */
export async function retryDocument(input: {
  tenantId: string;
  documentId: string;
  retriedBy: string;
}): Promise<"OK" | "NOT_FOUND" | "NOT_FAILED"> {
  const { tenantId, documentId, retriedBy } = input;
  return withTenant(tenantId, async (tx) => {
    const { count } = await tx.document.updateMany({
      where: { id: documentId, status: "FAILED" },
      data: { status: "UPLOADED", failureReason: null, attempts: 0, nextAttemptAt: new Date(), claimToken: null, claimedUntil: null },
    });
    if (count === 0) return (await tx.document.count({ where: { id: documentId } })) === 0 ? "NOT_FOUND" : "NOT_FAILED";
    await recordAudit(tx, { tenantId, action: "document.retried", actor: retriedBy, documentId });
    return "OK";
  });
}

export interface DocumentRow {
  id: string;
  fileName: string;
  status: string;
  failureReason: string | null;
  uploadedAt: string;
  vendor: string | null;
  invoiceNumber: string | null;
  total: string | null;
}

export interface DocumentList {
  rows: DocumentRow[];
  page: number;
  pageCount: number;
  counts: Record<StatusGroup, number>;
}

export const PAGE_SIZE = 50;
const SEARCHABLE = ["vendor_name", "invoice_number"];

export async function listDocuments(input: {
  tenantId: string;
  query: string;
  group: StatusGroup | null;
  page: number;
}): Promise<DocumentList> {
  const { tenantId, query, group, page } = input;
  const matches: Prisma.DocumentWhereInput = query
    ? {
        OR: [
          { originalFilename: { contains: query, mode: "insensitive" } },
          {
            extractions: {
              some: {
                fields: { some: { field: { key: { in: SEARCHABLE } }, value: { contains: query, mode: "insensitive" } } },
              },
            },
          },
        ],
      }
    : {};
  const inGroup = (g: StatusGroup) => ({ status: { in: statusesIn(g) as DocumentStatus[] } });

  return withTenant(tenantId, async (tx) => {
    const byStatus = await tx.document.groupBy({ by: ["status"], where: matches, _count: true });
    const counts = Object.fromEntries(
      STATUS_GROUPS.map((g) => [
        g,
        byStatus.filter((s) => statusesIn(g).includes(s.status)).reduce((sum, s) => sum + s._count, 0),
      ]),
    ) as Record<StatusGroup, number>;
    const total = group ? counts[group] : Object.values(counts).reduce((a, b) => a + b, 0);
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const current = Math.min(Math.max(1, page), pageCount);

    const documents = await tx.document.findMany({
      where: { ...matches, ...(group ? inGroup(group) : {}) },
      orderBy: [{ uploadedAt: "desc" }, { id: "desc" }],
      skip: (current - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: {
        extractions: {
          orderBy: { createdAt: "desc" },
          take: 1,
          include: {
            fields: {
              where: { field: { key: { in: [...SEARCHABLE, "total_amount"] } } },
              include: { field: true },
            },
          },
        },
      },
    });
    return {
      page: current,
      pageCount,
      counts,
      rows: documents.map((d) => {
        const value = (key: string) => d.extractions[0]?.fields.find((f) => f.field.key === key)?.value ?? null;
        return {
          id: d.id,
          fileName: d.originalFilename,
          status: d.status,
          failureReason: d.failureReason,
          uploadedAt: d.uploadedAt.toISOString(),
          vendor: value("vendor_name"),
          invoiceNumber: value("invoice_number"),
          total: value("total_amount"),
        };
      }),
    };
  });
}

/** The next invoices waiting for review, oldest first, for the "next" and "previous" buttons. */
export async function reviewNeighbours(tenantId: string, documentId: string): Promise<{ previous: string | null; next: string | null }> {
  return withTenant(tenantId, async (tx) => {
    const current = await tx.document.findUnique({ where: { id: documentId } });
    if (!current) return { previous: null, next: null };
    const waiting = { status: "NEEDS_REVIEW" as const, id: { not: documentId } };
    const [previous, next] = await Promise.all([
      tx.document.findFirst({ where: { ...waiting, uploadedAt: { lte: current.uploadedAt } }, orderBy: { uploadedAt: "desc" } }),
      tx.document.findFirst({ where: { ...waiting, uploadedAt: { gt: current.uploadedAt } }, orderBy: { uploadedAt: "asc" } }),
    ]);
    return { previous: previous?.id ?? null, next: next?.id ?? null };
  });
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ValueDetail {
  id: string;
  key: string;
  label: string;
  type: string;
  value: string | null;
  /** True when the value was found word for word on the page, so it can be highlighted. */
  grounded: boolean;
  confidence: number | null;
  corrected: boolean;
  neverWrong: boolean;
  pageId: string | null;
  box: Box | null;
}

export interface DocumentDetail {
  id: string;
  fileName: string;
  status: string;
  failureReason: string | null;
  uploadedAt: string;
  uploadedBy: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  pages: Array<{ id: string; pageNumber: number; width: number; height: number; hasImage: boolean }>;
  fields: ValueDetail[];
  lineItems: Array<{ id: string; values: ValueDetail[] }>;
  issues: Array<{ rule: string; severity: string; message: string | null; fieldKeys: string[] }>;
  /** Other invoices that look like the same one. */
  duplicates: Duplicate[];
}

function boxOf(v: { bboxX: number | null; bboxY: number | null; bboxWidth: number | null; bboxHeight: number | null }): Box | null {
  return v.bboxX != null && v.bboxY != null && v.bboxWidth != null && v.bboxHeight != null
    ? { x: v.bboxX, y: v.bboxY, width: v.bboxWidth, height: v.bboxHeight }
    : null;
}

export async function getDocumentDetail(tenantId: string, documentId: string): Promise<DocumentDetail | null> {
  return withTenant(tenantId, async (tx) => {
    const document = await tx.document.findUnique({
      where: { id: documentId },
      include: {
        pages: { orderBy: { pageNumber: "asc" } },
        extractions: {
          orderBy: { createdAt: "desc" },
          take: 1,
          include: {
            fields: { include: { field: true } },
            lineItems: { orderBy: { rowIndex: "asc" }, include: { values: { include: { field: true } } } },
            validations: { where: { status: "FAIL" } },
            reviewItems: { include: { corrections: true } },
          },
        },
      },
    });
    if (!document) return null;
    const extraction = document.extractions[0];
    const corrections = extraction?.reviewItems.flatMap((r) => r.corrections) ?? [];
    const corrected = new Set(corrections.map((c) => c.extractionFieldId ?? c.lineItemValueId));

    return {
      id: document.id,
      fileName: document.originalFilename,
      status: document.status,
      failureReason: document.failureReason,
      uploadedAt: document.uploadedAt.toISOString(),
      uploadedBy: document.uploadedBy,
      approvedAt: document.approvedAt?.toISOString() ?? null,
      approvedBy: document.approvedBy,
      pages: document.pages.map((p) => ({
        id: p.id,
        pageNumber: p.pageNumber,
        width: p.width,
        height: p.height,
        hasImage: p.imageUri !== null,
      })),
      fields: (extraction?.fields ?? [])
        .map((f) => ({
          id: f.id,
          key: f.field.key,
          label: f.field.label,
          type: f.field.type,
          value: f.value,
          grounded: f.grounded,
          confidence: f.confidence,
          corrected: corrected.has(f.id),
          neverWrong: f.field.neverWrong,
          pageId: f.pageId,
          box: boxOf(f),
        }))
        .sort(byReadingOrder),
      lineItems: (extraction?.lineItems ?? []).map((li) => ({
        id: li.id,
        values: li.values
          .map((v) => ({
            id: v.id,
            key: v.field.key,
            label: v.field.label,
            type: v.field.type,
            value: v.value,
            grounded: v.grounded,
            confidence: v.confidence,
            corrected: corrected.has(v.id),
            neverWrong: false,
            pageId: li.pageId,
            box: boxOf(v),
          }))
          .sort(byReadingOrder),
      })),
      issues: (extraction?.validations ?? []).map((v) => ({
        rule: v.ruleKey,
        severity: v.severity,
        message: v.message,
        fieldKeys: v.relatedFieldIds,
      })),
      duplicates: await findDuplicates(tx, documentId),
    };
  });
}

const READING_ORDER = [
  "vendor_name",
  "invoice_number",
  "invoice_date",
  "due_date",
  "bill_to_name",
  "subtotal",
  "tax_amount",
  "total_amount",
  "description",
  "quantity",
  "unit_price",
  "amount",
];

function byReadingOrder(a: { key: string }, b: { key: string }): number {
  const rank = (key: string) => (READING_ORDER.includes(key) ? READING_ORDER.indexOf(key) : READING_ORDER.length);
  return rank(a.key) - rank(b.key) || a.key.localeCompare(b.key);
}

/** Deletes every row that belongs to the given documents, children first. */
export async function deleteDocumentRows(tx: TenantScopedClient, documentIds: string[]): Promise<void> {
  const documentId = { in: documentIds };
  const extraction = { documentId };
  await tx.correction.deleteMany({ where: { reviewItem: { extraction } } });
  await tx.reviewItem.deleteMany({ where: { extraction } });
  await tx.export.deleteMany({ where: { extraction } });
  await tx.validation.deleteMany({ where: { extraction } });
  await tx.extractionLineItemValue.deleteMany({ where: { lineItem: { extraction } } });
  await tx.extractionLineItem.deleteMany({ where: { extraction } });
  await tx.extractionField.deleteMany({ where: { extraction } });
  await tx.llmCall.deleteMany({ where: { documentId } });
  await tx.extraction.deleteMany({ where: { documentId } });
  await tx.block.deleteMany({ where: { documentId } });
  await tx.page.deleteMany({ where: { documentId } });
  await tx.evalLabel.deleteMany({ where: { documentId } });
  await tx.document.deleteMany({ where: { id: documentId } });
}

/**
 * Removes a document, its page images, its original file and everything read
 * from it. Files go first: if that fails, the document is still listed and the
 * user can try again, instead of a file being left behind with no trace.
 */
export async function deleteDocument(input: { tenantId: string; documentId: string; deletedBy: string }): Promise<boolean> {
  const { tenantId, documentId, deletedBy } = input;
  return withTenant(tenantId, async (tx) => {
    // Holds off a worker that is reading this document, so it cannot add rows between the steps below.
    await tx.$queryRaw`SELECT id FROM documents WHERE id = ${documentId} FOR UPDATE`;
    const document = await tx.document.findUnique({ where: { id: documentId }, include: { pages: true } });
    if (!document) return false;
    await deleteKey(documentKey(tenantId, documentId));
    // Documents from before per-document folders existed keep their files elsewhere in storage.
    for (const uri of [document.storageUri, ...document.pages.map((p) => p.imageUri)]) {
      if (uri && path.isAbsolute(uri)) await deleteOldFile(uri);
    }
    await deleteDocumentRows(tx, [documentId]);
    await recordAudit(tx, { tenantId, action: "document.deleted", actor: deletedBy, documentId });
    return true;
  });
}

async function deleteOldFile(uri: string): Promise<void> {
  try {
    await deleteKey(storageKey(uri));
  } catch (err) {
    if (!(err instanceof StoragePathError)) throw err;
  }
}
