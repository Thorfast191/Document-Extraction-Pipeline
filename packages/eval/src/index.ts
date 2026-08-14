import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseDocument } from "@dep/parse";
import { extractFieldGroup, type ExtractedFieldValue } from "@dep/extract";
import { FIELD_SPECS, mimeTypeForFile, type DocumentTypeKey } from "./fixture-schemas.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../");
const FIXTURES_DIR = path.join(REPO_ROOT, "fixtures");
const LABELS_PATH = path.join(FIXTURES_DIR, "labels.json");
const OUTPUT_DIR = path.join(__dirname, "..", ".eval-output");

const FOLDER_BY_TYPE: Record<DocumentTypeKey, string> = {
  invoice: "invoices",
  purchase_order: "purchase_orders",
  receipt: "receipts",
};

const LABEL_BY_TYPE: Record<DocumentTypeKey, string> = {
  invoice: "Invoice",
  purchase_order: "Purchase Order",
  receipt: "Receipt",
};

interface LabelDocument {
  documentType: DocumentTypeKey;
  file: string;
  fields: Record<string, string | null>;
  lineItems: Array<Record<string, string | null>>;
}
interface LabelsFile {
  documents: LabelDocument[];
}

export interface PerFieldAccuracy {
  fieldKey: string;
  precision: number;
  recall: number;
  groundingRate: number;
  /** Number of documents where this field had a human-entered ground-truth value. */
  sampleSize: number;
}

export interface EvalReport {
  documentTypeKey: string;
  documentsEvaluated: number;
  documentsSkippedUnlabeled: number;
  perField: PerFieldAccuracy[];
  /**
   * Simplified proxy: fraction of evaluated documents where every field
   * either matched ground truth or was correctly identified as absent.
   * The real STP-rate formula (docs/PLAN.md §3) additionally requires
   * validation results and the full 5-signal confidence score — that
   * wiring doesn't exist until Phase 5, so this is not that number. Do not
   * report it as such.
   */
  stpRateSimplified: number;
  generatedAt: string;
}

interface FieldTally {
  tp: number;
  fp: number;
  fn: number;
  groundedCount: number;
  extractedCount: number;
  labeledCount: number;
}

/**
 * Runs extraction against every hand-labeled fixture of the given document
 * type and reports per-field precision/recall/grounding-rate, per
 * BUILD-SPEC.md Phase 4. Ground truth comes from fixtures/labels.json —
 * documents with no non-null field values are skipped (unlabeled), not
 * counted as failures.
 */
export async function runEval(documentTypeKey: DocumentTypeKey): Promise<EvalReport> {
  const labelsFile = JSON.parse(await readFile(LABELS_PATH, "utf-8")) as LabelsFile;
  const allOfType = labelsFile.documents.filter((d) => d.documentType === documentTypeKey);
  const candidates = allOfType.filter((d) => Object.values(d.fields).some((v) => v !== null));

  const fieldSpecs = FIELD_SPECS[documentTypeKey];
  const groupKeys = [...new Set(fieldSpecs.map((f) => f.groupKey))];
  const tallies = new Map<string, FieldTally>(
    fieldSpecs.map((f) => [f.key, { tp: 0, fp: 0, fn: 0, groundedCount: 0, extractedCount: 0, labeledCount: 0 }]),
  );

  let perfectDocuments = 0;
  let parseFailures = 0;

  for (const doc of candidates) {
    const storageUri = path.join(FIXTURES_DIR, FOLDER_BY_TYPE[documentTypeKey], doc.file);
    const mimeType = mimeTypeForFile(doc.file);
    const outputDir = path.join(OUTPUT_DIR, documentTypeKey, path.parse(doc.file).name);

    const outcome = await parseDocument({ storageUri, mimeType, outputDir });
    if (!outcome.ok) {
      console.error(`SKIP ${doc.file}: parse failed [${outcome.kind}] — ${outcome.reason}`);
      parseFailures++;
      continue;
    }
    const parsed = outcome.document;

    const extractedByKey = new Map<string, ExtractedFieldValue>();
    for (const groupKey of groupKeys) {
      const groupFields = fieldSpecs.filter((f) => f.groupKey === groupKey);
      try {
        const values = await extractFieldGroup({
          parsed,
          fields: groupFields,
          documentTypeLabel: LABEL_BY_TYPE[documentTypeKey],
        });
        for (const v of values) extractedByKey.set(v.fieldKey, v);
      } catch (err) {
        console.error(
          `  extraction failed for ${doc.file} group=${groupKey}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    let documentPerfect = true;
    for (const field of fieldSpecs) {
      const tally = tallies.get(field.key)!;
      const labelValue = doc.fields[field.key] ?? null;
      const extracted = extractedByKey.get(field.key);
      const extractedValue = extracted?.value ?? null;

      if (labelValue !== null) tally.labeledCount++;
      if (extractedValue !== null) {
        tally.extractedCount++;
        if (extracted?.grounded) tally.groundedCount++;
      }

      const matches = labelValue !== null && extractedValue !== null && valuesMatch(labelValue, extractedValue);

      if (labelValue !== null && extractedValue !== null) {
        if (matches) tally.tp++;
        else {
          tally.fp++;
          tally.fn++;
        }
      } else if (labelValue === null && extractedValue !== null) {
        tally.fp++;
      } else if (labelValue !== null && extractedValue === null) {
        tally.fn++;
      }

      const fieldOk = labelValue === null ? extractedValue === null : matches;
      if (!fieldOk) documentPerfect = false;
    }

    if (documentPerfect) perfectDocuments++;
  }

  const documentsEvaluated = candidates.length - parseFailures;

  const perField: PerFieldAccuracy[] = fieldSpecs.map((f) => {
    const t = tallies.get(f.key)!;
    return {
      fieldKey: f.key,
      precision: ratio(t.tp, t.tp + t.fp),
      recall: ratio(t.tp, t.tp + t.fn),
      groundingRate: ratio(t.groundedCount, t.extractedCount),
      sampleSize: t.labeledCount,
    };
  });

  return {
    documentTypeKey,
    documentsEvaluated,
    documentsSkippedUnlabeled: allOfType.length - candidates.length,
    perField,
    stpRateSimplified: ratio(perfectDocuments, documentsEvaluated),
    generatedAt: new Date().toISOString(),
  };
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

function valuesMatch(a: string, b: string): boolean {
  const normalize = (s: string) => s.toLowerCase().replace(/[\s,$€£₹]/g, "").trim();
  return normalize(a) === normalize(b);
}
