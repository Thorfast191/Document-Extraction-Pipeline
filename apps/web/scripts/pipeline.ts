import { readFile } from "node:fs/promises";
import path from "node:path";
import { withTenant } from "@dep/db";
import { parseDocumentIsolated, type ParseFailureKind } from "@dep/parse";
import { LlmCallError, readDocument, type DocumentReading, type ModelCall } from "@dep/extract";
import { getActiveSchemaVersion } from "@dep/schema";
import type { ValidatableDocumentType } from "@dep/validate";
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

export class ClaimLostError extends Error {
  constructor() {
    super("Another worker has taken over this document.");
    this.name = "ClaimLostError";
  }
}

export type PipelineOutcome =
  | { ok: true; extractionId: string; extractionStatus: "AUTO_APPROVED" | "NEEDS_REVIEW" }
  | { ok: false; kind: keyof typeof FAILURE_TEXT };

/**
 * The missing "worker" logic (CLAUDE.md: `pnpm worker`): parse -> resolve
 * schema -> extract per field group (never one call for the whole document)
 * -> validate -> derive confidence (`readDocument`) -> auto-approve or route to review.
 * Auto-approval is off unless AUTO_APPROVE=on. Today's confidence score cannot
 * tell a wrong total from a right one (docs/BASELINE.md, problem 6), so turning
 * it on waits for the measurements in Phase 4.
 *
 * Never throws on a bad input file — failures are persisted to
 * `Document.failureReason` so admins see a clear reason (docs/BUILD-SPEC.md
 * Gate 7), not just a bare FAILED status.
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
  let reading: DocumentReading;
  try {
    reading = await readDocument({
      parsed,
      fields: schemaVersion.fields,
      documentTypeKey: document.documentType.key as ValidatableDocumentType,
      documentTypeLabel: document.documentType.label,
      onCall,
    });
  } catch (err) {
    if (err instanceof LlmCallError) await recordAiCost(tenantId, err.costUsd);
    throw err;
  }
  await countAiDocument(tenantId);
  const documentAutoApproves = process.env.AUTO_APPROVE === "on" && reading.clearsEveryCheck;

  await withTenant(tenantId, (tx) => tx.document.update({ where: { id: documentId }, data: { status: "VALIDATING" } }));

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
      const extracted = reading.fields.get(f.key) ?? null;
      const pageId = extracted?.pageNumber != null ? (pageIdByNumber.get(extracted.pageNumber) ?? null) : null;
      await tx.extractionField.create({
        data: {
          tenantId,
          extractionId: extraction.id,
          fieldId: f.id,
          value: extracted?.value ?? null,
          normalizedValue: extracted?.normalizedValue ?? null,
          confidence: reading.confidence.get(f.key) ?? null,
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

    for (const [rowIndex, li] of reading.lineItems.entries()) {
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

    if (reading.validations.length > 0) {
      await tx.validation.createMany({
        data: reading.validations.map((r) => ({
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
    const minConfidence = Math.min(1, ...reading.confidence.values());
    await enqueueForReview({ tenantId, extractionId, priority: Math.round(minConfidence * 100) });
  }

  return { ok: true, extractionId, extractionStatus: approved ? "AUTO_APPROVED" : "NEEDS_REVIEW" };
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
