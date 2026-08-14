import path from "node:path";
import { fileURLToPath } from "node:url";
import { withTenant } from "@dep/db";
import { parseDocument, type ParsedDocument } from "@dep/parse";
import {
  extractFieldGroup,
  extractLineItems,
  scoreConfidence,
  type ExtractedFieldValue,
  type ExtractedLineItem,
  type LlmCallResult,
} from "@dep/extract";
import { getActiveSchemaVersion, type ResolvedField } from "@dep/schema";
import { validateExtraction, type ValidatableDocumentType, type ValidationResult } from "@dep/validate";
import { enqueueForReview } from "@dep/review";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../");
const PARSE_OUTPUT_ROOT = path.join(REPO_ROOT, "storage", "parsed");

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

/**
 * docs/PLAN.md §3 document-level STP gate. (The per-field auto-approve/
 * review/high-priority thresholds described in the same section govern
 * which fields a reviewer sees flagged inside the review UI, not this
 * document-level gate — not wired up here; `ExtractionField.confidence` is
 * persisted so that UI work can consume it later.)
 */
const NEVER_WRONG_AUTO_APPROVE_MIN = 0.95;
const DOCUMENT_AVERAGE_AUTO_APPROVE_MIN = 0.9;

export type PipelineOutcome =
  | { ok: true; extractionId: string; extractionStatus: "AUTO_APPROVED" | "NEEDS_REVIEW" }
  | { ok: false; kind: string; reason: string };

/**
 * The missing "worker" logic (CLAUDE.md: `pnpm worker`): parse -> resolve
 * schema -> extract per field group (never one call for the whole document)
 * -> validate -> derive confidence -> auto-approve or route to review.
 * Never throws on a bad input file — failures are persisted to
 * `Document.failureReason` so admins see a clear reason (docs/BUILD-SPEC.md
 * Gate 7), not just a bare FAILED status.
 *
 * Simplifications, documented rather than silently assumed (per
 * scoreConfidence's own docstring allowance):
 * - Document type is taken from `Document.documentTypeId` as asserted at
 *   upload time; `classifyDocument` isn't used as a cross-check yet.
 * - `verbatimMatch` and `groundingQuality` collapse to the same signal —
 *   both come from the one substring-grounding search in `groundValue`;
 *   there's no "plausible region" heuristic yet, so a grounded value always
 *   scores 1.0 on both rather than 0.5 for an implausible-but-real match.
 * - `secondPassAgreement` and `presencePriorConsistency` are neutral 1.0 —
 *   a second independent extraction pass and a real eval_labels-derived
 *   prior aren't wired up yet.
 */
export async function runExtractionPipeline(tenantId: string, documentId: string): Promise<PipelineOutcome> {
  const document = await withTenant(tenantId, (tx) =>
    tx.document.findUniqueOrThrow({ where: { id: documentId }, include: { documentType: true } }),
  );

  const schemaVersion = await getActiveSchemaVersion({ tenantId, documentTypeId: document.documentTypeId });
  if (!schemaVersion) {
    const reason = `No active schema is configured for document type "${document.documentType.key}".`;
    await failDocument(tenantId, documentId, reason);
    return { ok: false, kind: "NO_SCHEMA", reason };
  }

  await withTenant(tenantId, (tx) =>
    tx.document.update({ where: { id: documentId }, data: { status: "PARSING", failureReason: null } }),
  );

  const storageUri = path.isAbsolute(document.storageUri)
    ? document.storageUri
    : path.join(REPO_ROOT, document.storageUri);
  const mimeType = MIME_BY_EXT[path.extname(storageUri).toLowerCase()];
  if (!mimeType) {
    const reason = `Unrecognized file extension: "${path.extname(storageUri)}".`;
    await failDocument(tenantId, documentId, reason);
    return { ok: false, kind: "UNSUPPORTED_TYPE", reason };
  }

  const outputDir = path.join(PARSE_OUTPUT_ROOT, tenantId, documentId);
  const parseOutcome = await parseDocument({ storageUri, mimeType, outputDir });
  if (!parseOutcome.ok) {
    await failDocument(tenantId, documentId, `[${parseOutcome.kind}] ${parseOutcome.reason}`);
    return { ok: false, kind: parseOutcome.kind, reason: parseOutcome.reason };
  }
  const parsed = parseOutcome.document;

  const pageRows = await withTenant(tenantId, (tx) =>
    Promise.all(
      parsed.pages.map((p) =>
        tx.page.upsert({
          where: { documentId_pageNumber: { documentId, pageNumber: p.pageNumber } },
          create: { tenantId, documentId, pageNumber: p.pageNumber, width: p.width, height: p.height, imageUri: p.imageUri },
          update: { width: p.width, height: p.height, imageUri: p.imageUri },
        }),
      ),
    ),
  );
  const pageIdByNumber = new Map(pageRows.map((p) => [p.pageNumber, p.id]));

  await withTenant(tenantId, (tx) =>
    tx.document.update({
      where: { id: documentId },
      data: { status: "EXTRACTING", pageCount: parsed.pages.length },
    }),
  );

  const headerFields = schemaVersion.fields.filter((f) => !f.isLineItem);
  const lineItemFields = schemaVersion.fields.filter((f) => f.isLineItem);

  const llmCalls: Array<{ purpose: string; call: LlmCallResult }> = [];
  const extractedByKey = await extractHeaderFields(parsed, headerFields, document.documentType.label, llmCalls);
  const extractedLineItems = await extractAllLineItems(parsed, lineItemFields, document.documentType.label, llmCalls);

  await withTenant(tenantId, (tx) => tx.document.update({ where: { id: documentId }, data: { status: "VALIDATING" } }));

  const tableDetected = parsed.blocks.some((b) => b.tableId != null);
  const neverWrongFieldKeys = headerFields.filter((f) => f.neverWrong).map((f) => f.key);
  const validationResults = validateExtraction({
    documentTypeKey: document.documentType.key as ValidatableDocumentType,
    fields: Object.fromEntries(headerFields.map((f) => [f.key, extractedByKey.get(f.key)?.value ?? null])),
    lineItems: extractedLineItems.map((li) => Object.fromEntries(li.values.map((v) => [v.fieldKey, v.value]))),
    tableDetected,
    neverWrongFieldKeys,
  });

  const fieldConfidence = new Map<string, number>();
  for (const f of headerFields) {
    const extracted = extractedByKey.get(f.key);
    fieldConfidence.set(f.key, confidenceForField(f.key, f.neverWrong ?? false, extracted ?? null, validationResults));
  }

  const anyGlobalValidationFailed = validationResults.some((r) => r.status === "FAIL");
  const neverWrongFieldsAllClearStrictBar = neverWrongFieldKeys.every(
    (key) => (fieldConfidence.get(key) ?? 0) >= NEVER_WRONG_AUTO_APPROVE_MIN,
  );
  const averageConfidence =
    headerFields.length === 0 ? 1 : [...fieldConfidence.values()].reduce((a, b) => a + b, 0) / headerFields.length;

  const documentAutoApproves =
    !anyGlobalValidationFailed && neverWrongFieldsAllClearStrictBar && averageConfidence >= DOCUMENT_AVERAGE_AUTO_APPROVE_MIN;

  const extractionId = await withTenant(tenantId, async (tx) => {
    // CLAUDE.md: "reprocessing must replace, not duplicate." Link the new
    // extraction to whatever was previously produced for this document (if
    // anything) via reprocessedFromId, and close out any still-pending
    // review item on the superseded extraction so a reviewer never edits a
    // record that's no longer the canonical one.
    const previousExtraction = await tx.extraction.findFirst({
      where: { documentId },
      orderBy: { createdAt: "desc" },
    });

    const extraction = await tx.extraction.create({
      data: {
        tenantId,
        documentId,
        schemaVersionId: schemaVersion.id,
        status: "PENDING",
        reprocessedFromId: previousExtraction?.id ?? null,
      },
    });

    if (previousExtraction) {
      await tx.reviewItem.updateMany({
        where: { extractionId: previousExtraction.id, status: "PENDING" },
        data: { status: "DONE" },
      });
    }

    if (llmCalls.length > 0) {
      await tx.llmCall.createMany({
        data: llmCalls.map(({ purpose, call }) => ({
          tenantId,
          documentId,
          extractionId: extraction.id,
          purpose,
          model: call.model,
          attempts: call.attempts,
          durationMs: call.durationMs,
          promptTokens: call.promptTokens,
          completionTokens: call.completionTokens,
          costUsd: call.costUsd,
        })),
      });
    }

    for (const f of headerFields) {
      const extracted = extractedByKey.get(f.key) ?? null;
      const pageId = extracted?.pageNumber != null ? (pageIdByNumber.get(extracted.pageNumber) ?? null) : null;
      await tx.extractionField.create({
        data: {
          tenantId,
          extractionId: extraction.id,
          fieldId: f.id,
          value: extracted?.value ?? null,
          normalizedValue: extracted?.normalizedValue ?? null,
          confidence: fieldConfidence.get(f.key) ?? null,
          grounded: extracted?.grounded ?? false,
          pageId,
          bboxX: extracted?.bbox?.x ?? null,
          bboxY: extracted?.bbox?.y ?? null,
          bboxWidth: extracted?.bbox?.width ?? null,
          bboxHeight: extracted?.bbox?.height ?? null,
          modelSelfReportedConfidence: extracted?.modelSelfReportedConfidence ?? null,
        },
      });
    }

    for (const [rowIndex, li] of extractedLineItems.entries()) {
      const pageId = li.pageNumber != null ? (pageIdByNumber.get(li.pageNumber) ?? null) : null;
      const row = await tx.extractionLineItem.create({
        data: {
          tenantId,
          extractionId: extraction.id,
          rowIndex,
          rowKind: li.rowKind,
          pageId,
          bboxX: li.bbox?.x ?? null,
          bboxY: li.bbox?.y ?? null,
          bboxWidth: li.bbox?.width ?? null,
          bboxHeight: li.bbox?.height ?? null,
        },
      });
      for (const v of li.values) {
        const field = lineItemFields.find((f) => f.key === v.fieldKey);
        if (!field) continue;
        await tx.extractionLineItemValue.create({
          data: {
            tenantId,
            lineItemId: row.id,
            fieldId: field.id,
            value: v.value,
            normalizedValue: v.normalizedValue,
            grounded: v.grounded,
            bboxX: v.bbox?.x ?? null,
            bboxY: v.bbox?.y ?? null,
            bboxWidth: v.bbox?.width ?? null,
            bboxHeight: v.bbox?.height ?? null,
          },
        });
      }
    }

    if (validationResults.length > 0) {
      await tx.validation.createMany({
        data: validationResults.map((r) => ({
          tenantId,
          extractionId: extraction.id,
          ruleKey: r.ruleKey,
          status: r.status,
          severity: r.severity,
          message: r.message,
          relatedFieldIds: r.relatedFieldKeys,
        })),
      });
    }

    await tx.extraction.update({
      where: { id: extraction.id },
      data: { status: documentAutoApproves ? "AUTO_APPROVED" : "NEEDS_REVIEW" },
    });
    await tx.document.update({
      where: { id: documentId },
      data: { status: documentAutoApproves ? "APPROVED" : "NEEDS_REVIEW" },
    });

    return extraction.id;
  });

  if (!documentAutoApproves) {
    const minConfidence = Math.min(1, ...fieldConfidence.values());
    await enqueueForReview({ tenantId, extractionId, priority: Math.round(minConfidence * 100) });
  }

  return { ok: true, extractionId, extractionStatus: documentAutoApproves ? "AUTO_APPROVED" : "NEEDS_REVIEW" };
}

async function extractHeaderFields(
  parsed: ParsedDocument,
  headerFields: ResolvedField[],
  documentTypeLabel: string,
  llmCalls: Array<{ purpose: string; call: LlmCallResult }>,
): Promise<Map<string, ExtractedFieldValue>> {
  const groupKeys = [...new Set(headerFields.map((f) => f.groupKey))];
  const byKey = new Map<string, ExtractedFieldValue>();
  for (const groupKey of groupKeys) {
    const groupFields = headerFields.filter((f) => f.groupKey === groupKey);
    const values = await extractFieldGroup({
      parsed,
      fields: groupFields,
      documentTypeLabel,
      onLlmCall: (call) => llmCalls.push({ purpose: `field_group:${groupKey}`, call }),
    });
    for (const v of values) byKey.set(v.fieldKey, v);
  }
  return byKey;
}

/**
 * Multiple line-item groupKeys (e.g. a table split into two field groups)
 * would need row alignment across groups, which isn't implemented — every
 * schema seeded so far uses a single line-item groupKey, so this
 * concatenates rows per group without attempting to merge them. Flagged,
 * not silently assumed away.
 */
async function extractAllLineItems(
  parsed: ParsedDocument,
  lineItemFields: ResolvedField[],
  documentTypeLabel: string,
  llmCalls: Array<{ purpose: string; call: LlmCallResult }>,
): Promise<ExtractedLineItem[]> {
  const groupKeys = [...new Set(lineItemFields.map((f) => f.groupKey))];
  const rows: ExtractedLineItem[] = [];
  for (const groupKey of groupKeys) {
    const groupFields = lineItemFields.filter((f) => f.groupKey === groupKey);
    const groupRows = await extractLineItems({
      parsed,
      fields: groupFields,
      documentTypeLabel,
      onLlmCall: (call) => llmCalls.push({ purpose: `line_items:${groupKey}`, call }),
    });
    rows.push(...groupRows);
  }
  return rows;
}

function confidenceForField(
  fieldKey: string,
  neverWrong: boolean,
  extracted: ExtractedFieldValue | null,
  validationResults: ValidationResult[],
): number {
  const grounded = extracted?.grounded ?? false;
  const related = validationResults.filter(
    (r) => r.relatedFieldKeys.includes(fieldKey) && r.status !== "NOT_APPLICABLE",
  );
  const anyRelatedFailed = related.some((r) => r.status === "FAIL");
  const validationPassRate =
    related.length === 0 ? 1 : neverWrong && anyRelatedFailed ? 0 : related.filter((r) => r.status === "PASS").length / related.length;

  return scoreConfidence({
    verbatimMatch: grounded ? 1 : 0,
    groundingQuality: grounded ? 1 : 0,
    validationPassRate,
    secondPassAgreement: 1,
    presencePriorConsistency: 1,
  });
}

async function failDocument(tenantId: string, documentId: string, reason: string): Promise<void> {
  await withTenant(tenantId, (tx) =>
    tx.document.update({ where: { id: documentId }, data: { status: "FAILED", failureReason: reason } }),
  );
}
