import { withTenant } from "@dep/db";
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

export interface RecordCorrectionInput {
  reviewItemId: string;
  tenantId: string;
  extractionFieldId?: string;
  lineItemValueId?: string;
  originalValue: string | null;
  correctedValue: string | null;
  correctedBy: string;
}

/**
 * Persists the correction with its original value, corrected value, field,
 * and source (CLAUDE.md — this is the training signal and the accuracy
 * record), applies it to the live extraction record, then re-validates
 * before the record can be approved (docs/PLAN.md §5).
 *
 * Simplification: `tableDetected` for the re-validation pass is inferred
 * from whether the extraction has any recorded line items, since the raw
 * Phase 3 "was a table region detected at all" signal isn't persisted
 * anywhere in the current schema.
 */
export async function recordCorrection(input: RecordCorrectionInput): Promise<ValidationResult[]> {
  return withTenant(input.tenantId, async (tx) => {
    await tx.correction.create({
      data: {
        tenantId: input.tenantId,
        reviewItemId: input.reviewItemId,
        extractionFieldId: input.extractionFieldId,
        lineItemValueId: input.lineItemValueId,
        originalValue: input.originalValue,
        correctedValue: input.correctedValue,
        correctedBy: input.correctedBy,
      },
    });

    if (input.extractionFieldId) {
      await tx.extractionField.update({
        where: { id: input.extractionFieldId },
        data: { value: input.correctedValue, normalizedValue: input.correctedValue },
      });
    }
    if (input.lineItemValueId) {
      await tx.extractionLineItemValue.update({
        where: { id: input.lineItemValueId },
        data: { value: input.correctedValue, normalizedValue: input.correctedValue },
      });
    }

    const reviewItem = await tx.reviewItem.findUniqueOrThrow({
      where: { id: input.reviewItemId },
      include: {
        extraction: {
          include: {
            document: { include: { documentType: true } },
            fields: { include: { field: true } },
            lineItems: { include: { values: { include: { field: true } } } },
          },
        },
      },
    });
    const extraction = reviewItem.extraction;

    const fields: Record<string, string | null> = {};
    const neverWrongFieldKeys: string[] = [];
    for (const ef of extraction.fields) {
      fields[ef.field.key] = ef.value;
      if (ef.field.neverWrong) neverWrongFieldKeys.push(ef.field.key);
    }

    const lineItems = extraction.lineItems.map((li) => {
      const row: Record<string, string | null> = {};
      for (const v of li.values) row[v.field.key] = v.value;
      return row;
    });

    const results = validateExtraction({
      documentTypeKey: extraction.document.documentType.key as ValidatableDocumentType,
      fields,
      lineItems,
      tableDetected: extraction.lineItems.length > 0,
      neverWrongFieldKeys,
    });

    await tx.validation.deleteMany({ where: { extractionId: extraction.id } });
    if (results.length > 0) {
      await tx.validation.createMany({
        data: results.map((r) => ({
          tenantId: input.tenantId,
          extractionId: extraction.id,
          ruleKey: r.ruleKey,
          status: r.status,
          severity: r.severity,
          message: r.message,
          relatedFieldIds: r.relatedFieldKeys,
        })),
      });
    }

    return results;
  });
}
