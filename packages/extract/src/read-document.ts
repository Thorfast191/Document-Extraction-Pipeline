import type { ParsedDocument } from "@dep/parse";
import { validateExtraction, type ValidatableDocumentType, type ValidationResult } from "@dep/validate";
import type { LlmCallResult } from "./client.js";
import {
  extractFieldGroup,
  extractLineItems,
  scoreConfidence,
  type ExtractedFieldValue,
  type ExtractedLineItem,
  type FieldSpec,
} from "./index.js";

export interface DocumentField extends FieldSpec {
  /** Fields sharing a groupKey are read together in one call. */
  groupKey: string;
  isLineItem?: boolean;
  neverWrong?: boolean;
}

export interface ModelCall {
  purpose: string;
  call: LlmCallResult;
}

export interface DocumentReading {
  fields: Map<string, ExtractedFieldValue>;
  lineItems: ExtractedLineItem[];
  validations: ValidationResult[];
  confidence: Map<string, number>;
  /** Good enough to approve without a person, if the owner has switched that on. */
  clearsEveryCheck: boolean;
}

/** docs/PLAN.md §3: what a document needs before it may skip review. */
const NEVER_WRONG_MIN = 0.95;
const DOCUMENT_AVERAGE_MIN = 0.9;

/**
 * Reads a parsed document: extract per field group, validate, derive the
 * confidence. The worker and `pnpm eval` both use this, so what is measured is
 * what customers get.
 *
 * Simplifications, stated rather than silently assumed: `verbatimMatch` and
 * `groundingQuality` are the same signal, and there is no second independent
 * pass and no prior per document type yet, so those two count as 1.
 */
export async function readDocument(input: {
  parsed: ParsedDocument;
  fields: DocumentField[];
  documentTypeKey: ValidatableDocumentType;
  documentTypeLabel: string;
  onCall?: (made: ModelCall) => void | Promise<void>;
}): Promise<DocumentReading> {
  const { parsed, documentTypeLabel } = input;
  const header = input.fields.filter((f) => !f.isLineItem);
  const groups = (fields: DocumentField[]) => [...new Set(fields.map((f) => f.groupKey))];

  const values = new Map<string, ExtractedFieldValue>();
  for (const groupKey of groups(header)) {
    const read = await extractFieldGroup({
      parsed,
      documentTypeLabel,
      fields: header.filter((f) => f.groupKey === groupKey),
      onLlmCall: (call) => input.onCall?.({ purpose: `field_group:${groupKey}`, call }),
    });
    for (const value of read) values.set(value.fieldKey, value);
  }

  // Every schema so far has one group of line-item fields. Two would need their rows matched up.
  const itemFields = input.fields.filter((f) => f.isLineItem);
  const lineItems: ExtractedLineItem[] = [];
  for (const groupKey of groups(itemFields)) {
    const rows = await extractLineItems({
      parsed,
      documentTypeLabel,
      fields: itemFields.filter((f) => f.groupKey === groupKey),
      onLlmCall: (call) => input.onCall?.({ purpose: `line_items:${groupKey}`, call }),
    });
    lineItems.push(...rows);
  }

  const neverWrong = header.filter((f) => f.neverWrong).map((f) => f.key);
  const validations = validateExtraction({
    documentTypeKey: input.documentTypeKey,
    fields: Object.fromEntries(header.map((f) => [f.key, values.get(f.key)?.value ?? null])),
    lineItems: lineItems.map((row) => Object.fromEntries(row.values.map((v) => [v.fieldKey, v.value]))),
    tableDetected: parsed.blocks.some((b) => b.tableId != null),
    neverWrongFieldKeys: neverWrong,
  });

  const confidence = new Map(
    header.map((f) => [f.key, confidenceFor(f.key, f.neverWrong ?? false, values.get(f.key)?.grounded ?? false, validations)]),
  );
  const average = header.length === 0 ? 1 : [...confidence.values()].reduce((a, b) => a + b, 0) / header.length;
  return {
    fields: values,
    lineItems,
    validations,
    confidence,
    clearsEveryCheck:
      validations.every((v) => v.status !== "FAIL") &&
      neverWrong.every((key) => (confidence.get(key) ?? 0) >= NEVER_WRONG_MIN) &&
      average >= DOCUMENT_AVERAGE_MIN,
  };
}

function confidenceFor(key: string, neverWrong: boolean, grounded: boolean, validations: ValidationResult[]): number {
  const related = validations.filter((v) => v.relatedFieldKeys.includes(key) && v.status !== "NOT_APPLICABLE");
  const passed = related.filter((v) => v.status === "PASS").length;
  return scoreConfidence({
    verbatimMatch: grounded ? 1 : 0,
    groundingQuality: grounded ? 1 : 0,
    validationPassRate: related.length === 0 ? 1 : neverWrong && passed < related.length ? 0 : passed / related.length,
    secondPassAgreement: 1,
    presencePriorConsistency: 1,
  });
}
