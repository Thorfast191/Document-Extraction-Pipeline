import { readFile } from "node:fs/promises";
import path from "node:path";
import { withTenant } from "@dep/db";
import { parseDocumentIsolated, type ParsedDocument, type ParseFailureKind } from "@dep/parse";
import {
  extractFieldGroup,
  extractLineItems,
  LlmCallError,
  scoreConfidence,
  type ExtractedFieldValue,
  type ExtractedLineItem,
  type LlmCallResult,
} from "@dep/extract";
import { getActiveSchemaVersion, type ResolvedField } from "@dep/schema";
import { validateExtraction, type ValidatableDocumentType, type ValidationResult } from "@dep/validate";
import { enqueueForReview, findDuplicates } from "@dep/review";
import { documentKey, storageKey, storagePath } from "@dep/storage";
import { countAiDocument, recordAiCost } from "../lib/ai-budget";
import { maySendToModel } from "./hosted-ai";

const MAX_PAGES = 20;
const PARSE_TIMEOUT_MS = 120_000;

/** Older documents have no stored type; theirs comes from the extension we gave the file. */
const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
};

/** What the user is told. The technical reason stays out of the page and out of the logs. */
const FAILURE_TEXT: Record<ParseFailureKind | "NO_SCHEMA" | "NOT_APPROVED", string> = {
  EMPTY_FILE: "This file is empty. Upload it again.",
  ENCRYPTED: "This PDF is protected with a password. Save a copy without the password and upload that.",
  CORRUPT: "This file is damaged and cannot be opened. Export it again and upload the new copy.",
  UNSUPPORTED_TYPE: "Only PDF, JPG and PNG files can be read.",
  TOO_MANY_PAGES: `This file has more than ${MAX_PAGES} pages. Upload only the invoice pages.`,
  TIMEOUT: "This file took too long to read. Try a simpler or smaller copy.",
  UNKNOWN: "This file could not be read. Try exporting it again as a PDF.",
  NO_SCHEMA: "Your account is not set up to read this type of document.",
  NOT_APPROVED: "Automatic reading is not switched on for your files yet.",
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

export class ClaimLostError extends Error {
  constructor() {
    super("Another worker has taken over this document.");
    this.name = "ClaimLostError";
  }
}

interface ModelCall {
  purpose: string;
  call: LlmCallResult;
}

export type PipelineOutcome =
  | { ok: true; extractionId: string; extractionStatus: "AUTO_APPROVED" | "NEEDS_REVIEW" }
  | { ok: false; kind: keyof typeof FAILURE_TEXT };

/**
 * The missing "worker" logic (CLAUDE.md: `pnpm worker`): parse -> resolve
 * schema -> extract per field group (never one call for the whole document)
 * -> validate -> derive confidence -> auto-approve or route to review.
 * Auto-approval is off unless AUTO_APPROVE=on. Today's confidence score cannot
 * tell a wrong total from a right one (docs/BASELINE.md, problem 6), so turning
 * it on waits for the measurements in Phase 4.
 *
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
export async function runExtractionPipeline(tenantId: string, documentId: string, claimToken?: string): Promise<PipelineOutcome> {
  const document = await withTenant(tenantId, (tx) =>
    tx.document.findUniqueOrThrow({ where: { id: documentId }, include: { documentType: true } }),
  );

  const schemaVersion = await getActiveSchemaVersion({ tenantId, documentTypeId: document.documentTypeId });
  if (!schemaVersion) return failDocument(tenantId, documentId, "NO_SCHEMA");

  await withTenant(tenantId, (tx) =>
    tx.document.update({ where: { id: documentId }, data: { status: "PARSING", failureReason: null } }),
  );

  const storageUri = storagePath(document.storageUri);
  const mimeType = document.mimeType ?? MIME_BY_EXT[path.extname(storageUri).toLowerCase()];
  if (!mimeType) return failDocument(tenantId, documentId, "UNSUPPORTED_TYPE");

  const outputDir = storagePath(path.join(documentKey(tenantId, documentId), "pages"));
  const parseOutcome = await parseDocumentIsolated(
    { storageUri, mimeType, outputDir, maxPages: MAX_PAGES },
    { timeoutMs: PARSE_TIMEOUT_MS },
  );
  if (!parseOutcome.ok) return failDocument(tenantId, documentId, parseOutcome.kind);
  const parsed = parseOutcome.document;
  if (!maySendToModel(await readFile(storageUri))) return failDocument(tenantId, documentId, "NOT_APPROVED");

  const pageRows = await withTenant(tenantId, (tx) =>
    Promise.all(
      parsed.pages.map((p) => {
        const page = { width: p.width, height: p.height, imageUri: p.imageUri && storageKey(p.imageUri) };
        return tx.page.upsert({
          where: { documentId_pageNumber: { documentId, pageNumber: p.pageNumber } },
          create: { tenantId, documentId, pageNumber: p.pageNumber, ...page },
          update: page,
        });
      }),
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

  const llmCalls: ModelCall[] = [];
  const onCall = async (made: ModelCall) => {
    llmCalls.push(made);
    await recordAiCost(tenantId, made.call.costUsd);
  };
  let extractedByKey: Map<string, ExtractedFieldValue>;
  let extractedLineItems: ExtractedLineItem[];
  try {
    extractedByKey = await extractHeaderFields(parsed, headerFields, document.documentType.label, onCall);
    extractedLineItems = await extractAllLineItems(parsed, lineItemFields, document.documentType.label, onCall);
  } catch (err) {
    if (err instanceof LlmCallError) await recordAiCost(tenantId, err.costUsd);
    throw err;
  }
  await countAiDocument(tenantId);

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
    process.env.AUTO_APPROVE === "on" && !anyGlobalValidationFailed && neverWrongFieldsAllClearStrictBar && averageConfidence >= DOCUMENT_AVERAGE_AUTO_APPROVE_MIN;

  const { extractionId, approved } = await withTenant(tenantId, async (tx) => {
    // A worker that was frozen past its claim must not overwrite what another one saved since.
    if (claimToken) {
      const mine = await tx.document.updateMany({ where: { id: documentId, claimToken }, data: { status: "VALIDATING" } });
      if (mine.count === 0) throw new ClaimLostError();
    }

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

    // A possible duplicate always goes to a person.
    const approved = documentAutoApproves && (await findDuplicates(tx, documentId)).length === 0;
    await tx.extraction.update({
      where: { id: extraction.id },
      data: { status: approved ? "AUTO_APPROVED" : "NEEDS_REVIEW" },
    });
    await tx.document.update({
      where: { id: documentId },
      data: { status: approved ? "APPROVED" : "NEEDS_REVIEW" },
    });

    return { extractionId: extraction.id, approved };
  });

  if (!approved) {
    const minConfidence = Math.min(1, ...fieldConfidence.values());
    await enqueueForReview({ tenantId, extractionId, priority: Math.round(minConfidence * 100) });
  }

  return { ok: true, extractionId, extractionStatus: approved ? "AUTO_APPROVED" : "NEEDS_REVIEW" };
}

async function extractHeaderFields(
  parsed: ParsedDocument,
  headerFields: ResolvedField[],
  documentTypeLabel: string,
  onCall: (made: ModelCall) => Promise<void>,
): Promise<Map<string, ExtractedFieldValue>> {
  const groupKeys = [...new Set(headerFields.map((f) => f.groupKey))];
  const byKey = new Map<string, ExtractedFieldValue>();
  for (const groupKey of groupKeys) {
    const groupFields = headerFields.filter((f) => f.groupKey === groupKey);
    const values = await extractFieldGroup({
      parsed,
      fields: groupFields,
      documentTypeLabel,
      onLlmCall: (call) => onCall({ purpose: `field_group:${groupKey}`, call }),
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
  onCall: (made: ModelCall) => Promise<void>,
): Promise<ExtractedLineItem[]> {
  const groupKeys = [...new Set(lineItemFields.map((f) => f.groupKey))];
  const rows: ExtractedLineItem[] = [];
  for (const groupKey of groupKeys) {
    const groupFields = lineItemFields.filter((f) => f.groupKey === groupKey);
    const groupRows = await extractLineItems({
      parsed,
      fields: groupFields,
      documentTypeLabel,
      onLlmCall: (call) => onCall({ purpose: `line_items:${groupKey}`, call }),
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

async function failDocument(
  tenantId: string,
  documentId: string,
  kind: keyof typeof FAILURE_TEXT,
): Promise<PipelineOutcome> {
  await withTenant(tenantId, (tx) =>
    tx.document.update({ where: { id: documentId }, data: { status: "FAILED", failureReason: FAILURE_TEXT[kind] } }),
  );
  return { ok: false, kind };
}
