import { withTenant, type Prisma, type TenantScopedClient } from "@dep/db";
import { validateExtraction, type ValidatableDocumentType, type ValidationResult } from "@dep/validate";

export type ReviewStatus = "PENDING" | "IN_PROGRESS" | "DONE";

export interface ReviewQueueItem {
  reviewItemId: string;
  extractionId: string;
  documentId: string;
  originalFilename: string;
  priority: number;
  status: ReviewStatus;
  createdAt: string;
}

/** Queue order is configurable; lowest-priority-number-first by default (docs/PLAN.md §3 — lowest confidence first). */
export async function enqueueForReview(params: {
  tenantId: string;
  extractionId: string;
  priority: number;
}): Promise<ReviewQueueItem> {
  return withTenant(params.tenantId, async (tx) => {
    const extraction = await tx.extraction.findUniqueOrThrow({
      where: { id: params.extractionId },
      include: { document: true },
    });
    const item = await tx.reviewItem.create({
      data: {
        tenantId: params.tenantId,
        extractionId: params.extractionId,
        priority: params.priority,
        status: "PENDING",
      },
    });
    return {
      reviewItemId: item.id,
      extractionId: item.extractionId,
      documentId: extraction.documentId,
      originalFilename: extraction.document.originalFilename,
      priority: item.priority,
      status: item.status,
      createdAt: item.createdAt.toISOString(),
    };
  });
}

export async function listReviewQueue(tenantId: string): Promise<ReviewQueueItem[]> {
  return withTenant(tenantId, async (tx) => {
    const items = await tx.reviewItem.findMany({
      where: { status: "PENDING" },
      orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
      include: { extraction: { include: { document: true } } },
    });
    return items.map((item) => ({
      reviewItemId: item.id,
      extractionId: item.extractionId,
      documentId: item.extraction.documentId,
      originalFilename: item.extraction.document.originalFilename,
      priority: item.priority,
      status: item.status,
      createdAt: item.createdAt.toISOString(),
    }));
  });
}

export type ReviewFailure =
  | { ok: false; kind: "NOT_FOUND" }
  /** Only documents waiting for review can be changed. Approved ones must be reopened first. */
  | { ok: false; kind: "NOT_IN_REVIEW" }
  /** Checks are failing, or it looks like a duplicate, and the reviewer has not confirmed they looked. */
  | { ok: false; kind: "HAS_ISSUES"; issues: ValidationResult[] };

const NOT_FOUND: ReviewFailure = { ok: false, kind: "NOT_FOUND" };
const NOT_IN_REVIEW: ReviewFailure = { ok: false, kind: "NOT_IN_REVIEW" };

/**
 * Adds a line to the audit trail inside the caller's transaction, so an action
 * and its record are saved together or not at all. `detail` must never contain
 * field values or file names.
 */
export async function recordAudit(
  tx: TenantScopedClient,
  event: { tenantId: string; action: string; actor: string; documentId?: string; detail?: Prisma.InputJsonValue },
): Promise<void> {
  await tx.auditEvent.create({ data: event });
}

export interface Duplicate {
  id: string;
  fileName: string;
  reason: "SAME_FILE" | "SAME_NUMBER";
}

/**
 * Other invoices of this company that look like the same one: the identical
 * file, or the same vendor with the same invoice number. Upper and lower case
 * and spaces at the ends do not matter. It is a warning, never a block: some
 * vendors do reuse numbers.
 */
export async function findDuplicates(tx: TenantScopedClient, documentId: string): Promise<Duplicate[]> {
  const rows = await tx.$queryRaw<Array<{ id: string; file_name: string; same_file: boolean }>>`
    WITH current AS (
      SELECT d.id, d.content_hash, d.original_filename, d.uploaded_at, v.vendor, v.number
      FROM documents d
      LEFT JOIN LATERAL (
        SELECT e.id FROM extractions e WHERE e.document_id = d.id ORDER BY e.created_at DESC LIMIT 1
      ) latest ON true
      LEFT JOIN LATERAL (
        SELECT max(lower(trim(ef.value))) FILTER (WHERE f.key = 'vendor_name') AS vendor,
               max(lower(trim(ef.value))) FILTER (WHERE f.key = 'invoice_number') AS number
        FROM extraction_fields ef JOIN fields f ON f.id = ef.field_id
        WHERE ef.extraction_id = latest.id
      ) v ON true
      WHERE d.status <> 'FAILED'
    )
    SELECT o.id, o.original_filename AS file_name, COALESCE(o.content_hash = me.content_hash, false) AS same_file
    FROM current me JOIN current o ON o.id <> me.id
    WHERE me.id = ${documentId}
      AND (o.content_hash = me.content_hash
        OR (me.vendor <> '' AND me.number <> '' AND o.vendor = me.vendor AND o.number = me.number))
    ORDER BY o.uploaded_at DESC
    LIMIT 5`;
  return rows.map((r) => ({ id: r.id, fileName: r.file_name, reason: r.same_file ? "SAME_FILE" : "SAME_NUMBER" }));
}

/** The newest extraction is the only one that counts; older ones are history. */
async function loadCurrent(tx: TenantScopedClient, documentId: string) {
  // Locks the document so that two reviewers cannot approve and correct at the same time.
  await tx.$queryRaw`SELECT id FROM documents WHERE id = ${documentId} FOR UPDATE`;
  const document = await tx.document.findUnique({ where: { id: documentId }, include: { documentType: true } });
  if (!document) return null;
  const extraction = await tx.extraction.findFirst({
    where: { documentId },
    orderBy: { createdAt: "desc" },
    include: {
      fields: { include: { field: true } },
      lineItems: { orderBy: { rowIndex: "asc" }, include: { values: { include: { field: true } } } },
    },
  });
  return extraction ? { document, extraction } : null;
}

type Current = NonNullable<Awaited<ReturnType<typeof loadCurrent>>>;

/**
 * Re-runs every check against the stored values and saves the results.
 *
 * Simplification: `tableDetected` is inferred from whether any line items were
 * extracted, because the parser's own signal is not persisted.
 */
async function revalidate(tx: TenantScopedClient, tenantId: string, current: Current): Promise<ValidationResult[]> {
  const { document, extraction } = current;
  const results = validateExtraction({
    documentTypeKey: document.documentType.key as ValidatableDocumentType,
    fields: Object.fromEntries(extraction.fields.map((f) => [f.field.key, f.value])),
    lineItems: extraction.lineItems.map((li) => Object.fromEntries(li.values.map((v) => [v.field.key, v.value]))),
    tableDetected: extraction.lineItems.length > 0,
    neverWrongFieldKeys: extraction.fields.filter((f) => f.field.neverWrong).map((f) => f.field.key),
  });
  await tx.validation.deleteMany({ where: { extractionId: extraction.id } });
  await tx.validation.createMany({
    data: results.map((r) => ({
      tenantId,
      extractionId: extraction.id,
      ruleKey: r.ruleKey,
      status: r.status,
      severity: r.severity,
      message: r.message,
      relatedFieldIds: r.relatedFieldKeys,
    })),
  });
  return results;
}

export interface RecordCorrectionInput {
  /** From the server-side session, like `correctedBy`. Never from the browser. */
  tenantId: string;
  documentId: string;
  /** An ExtractionField id or an ExtractionLineItemValue id. */
  valueId: string;
  correctedValue: string | null;
  correctedBy: string;
}

/**
 * Persists the correction with its original value, corrected value and field
 * (CLAUDE.md: this is the training signal and the accuracy record), applies it,
 * then re-validates. The original value is read from the database, so the
 * accuracy record cannot be falsified by the caller.
 */
export async function recordCorrection(
  input: RecordCorrectionInput,
): Promise<{ ok: true; validations: ValidationResult[] } | ReviewFailure> {
  const correctedValue = input.correctedValue?.trim() || null;
  return withTenant(input.tenantId, async (tx) => {
    const current = await loadCurrent(tx, input.documentId);
    if (!current) return NOT_FOUND;
    const field = current.extraction.fields.find((f) => f.id === input.valueId);
    const cell = current.extraction.lineItems.flatMap((li) => li.values).find((v) => v.id === input.valueId);
    const target = field ?? cell;
    if (!target) return NOT_FOUND;
    if (current.document.status !== "NEEDS_REVIEW") return NOT_IN_REVIEW;

    if (target.value !== correctedValue) {
      const reviewItem =
        (await tx.reviewItem.findFirst({
          where: { extractionId: current.extraction.id },
          orderBy: { createdAt: "desc" },
        })) ??
        (await tx.reviewItem.create({ data: { tenantId: input.tenantId, extractionId: current.extraction.id } }));
      await tx.correction.create({
        data: {
          tenantId: input.tenantId,
          reviewItemId: reviewItem.id,
          extractionFieldId: field?.id,
          lineItemValueId: cell?.id,
          originalValue: target.value,
          correctedValue,
          correctedBy: input.correctedBy,
        },
      });
      const data = { value: correctedValue, normalizedValue: correctedValue };
      if (field) await tx.extractionField.update({ where: { id: field.id }, data });
      else await tx.extractionLineItemValue.update({ where: { id: target.id }, data });
      target.value = correctedValue;
    }
    return { ok: true, validations: await revalidate(tx, input.tenantId, current) };
  });
}

/**
 * Marks a document as checked by a person. If any check still fails, the caller
 * must pass `acknowledgeIssues`, and what was acknowledged goes on the record.
 */
export async function approveDocument(input: {
  tenantId: string;
  documentId: string;
  approvedBy: string;
  acknowledgeIssues: boolean;
}): Promise<{ ok: true } | ReviewFailure> {
  return withTenant(input.tenantId, async (tx) => {
    const current = await loadCurrent(tx, input.documentId);
    if (!current) return NOT_FOUND;
    if (current.document.status !== "NEEDS_REVIEW") return NOT_IN_REVIEW;

    const issues = (await revalidate(tx, input.tenantId, current)).filter((v) => v.status === "FAIL");
    const duplicates = await findDuplicates(tx, input.documentId);
    if ((issues.length > 0 || duplicates.length > 0) && !input.acknowledgeIssues) {
      return { ok: false, kind: "HAS_ISSUES", issues };
    }

    await tx.extraction.update({ where: { id: current.extraction.id }, data: { status: "APPROVED" } });
    await tx.document.update({
      where: { id: input.documentId },
      data: { status: "APPROVED", approvedBy: input.approvedBy, approvedAt: new Date() },
    });
    await tx.reviewItem.updateMany({
      where: { extractionId: current.extraction.id, status: { not: "DONE" } },
      data: { status: "DONE" },
    });
    await recordAudit(tx, {
      tenantId: input.tenantId,
      action: "document.approved",
      actor: input.approvedBy,
      documentId: input.documentId,
      detail: { acknowledgedIssues: issues.map((i) => i.ruleKey), duplicatesAllowed: duplicates.map((d) => d.id) },
    });
    return { ok: true };
  });
}

/** Puts an approved document back into review, so a mistake found later can be corrected on the record. */
export async function reopenDocument(input: {
  tenantId: string;
  documentId: string;
  reopenedBy: string;
}): Promise<{ ok: true } | ReviewFailure> {
  return withTenant(input.tenantId, async (tx) => {
    const current = await loadCurrent(tx, input.documentId);
    if (!current) return NOT_FOUND;
    if (current.document.status !== "APPROVED") return NOT_IN_REVIEW;
    await tx.extraction.update({ where: { id: current.extraction.id }, data: { status: "NEEDS_REVIEW" } });
    await tx.document.update({
      where: { id: input.documentId },
      data: { status: "NEEDS_REVIEW", approvedBy: null, approvedAt: null },
    });
    await tx.reviewItem.create({ data: { tenantId: input.tenantId, extractionId: current.extraction.id } });
    await recordAudit(tx, {
      tenantId: input.tenantId,
      action: "document.reopened",
      actor: input.reopenedBy,
      documentId: input.documentId,
      detail: { wasAutoApproved: current.extraction.status === "AUTO_APPROVED" },
    });
    return { ok: true };
  });
}
