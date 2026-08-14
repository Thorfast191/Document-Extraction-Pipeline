import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FIELD_SPECS, LINE_ITEM_FIELD_SPECS, mimeTypeForFile, type DocumentTypeKey } from "./fixture-schemas.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../");
const FIXTURES_DIR = path.join(REPO_ROOT, "fixtures");
const LABELS_PATH = path.join(FIXTURES_DIR, "labels.json");

const FOLDER_TO_TYPE: Record<string, DocumentTypeKey> = {
  invoices: "invoice",
  purchase_orders: "purchase_order",
  receipts: "receipt",
};

interface LabelDocument {
  documentType: DocumentTypeKey;
  file: string;
  fields: Record<string, string | null>;
  lineItemFieldsHint: string[];
  lineItems: Array<Record<string, string | null>>;
}

interface LabelsFile {
  instructions: string;
  documents: LabelDocument[];
}

/**
 * Generates (or extends) fixtures/labels.json — the hand-labeled ground
 * truth `pnpm eval` compares against (BUILD-SPEC.md Phase 4). Machine-
 * generated labels are explicitly not acceptable as ground truth, so this
 * only creates the empty scaffold: every field value starts as null and
 * must be filled in by a human. Safe to re-run — existing filled-in values
 * are preserved, only missing documents/fields are added.
 */
async function main() {
  const existing = await loadExisting();
  const existingByKey = new Map(existing.map((d) => [`${d.documentType}/${d.file}`, d]));

  const documents: LabelDocument[] = [];
  const typeDirs = await readdir(FIXTURES_DIR, { withFileTypes: true });

  for (const dirEntry of typeDirs) {
    if (!dirEntry.isDirectory()) continue;
    const documentType = FOLDER_TO_TYPE[dirEntry.name];
    if (!documentType) continue;

    const files = await readdir(path.join(FIXTURES_DIR, dirEntry.name));
    for (const file of files) {
      try {
        mimeTypeForFile(file);
      } catch {
        continue;
      }

      const key = `${documentType}/${file}`;
      const already = existingByKey.get(key);
      const fieldKeys = FIELD_SPECS[documentType].map((f) => f.key);

      if (already) {
        for (const fieldKey of fieldKeys) {
          if (!(fieldKey in already.fields)) already.fields[fieldKey] = null;
        }
        documents.push(already);
      } else {
        documents.push({
          documentType,
          file,
          fields: Object.fromEntries(fieldKeys.map((k) => [k, null])),
          lineItemFieldsHint: LINE_ITEM_FIELD_SPECS[documentType].map((f) => f.key),
          lineItems: [],
        });
      }
    }
  }

  documents.sort((a, b) => (a.documentType + a.file).localeCompare(b.documentType + b.file));

  const labelsFile: LabelsFile = {
    instructions:
      "Fill in each null field with the exact value as it appears in the corresponding fixture file " +
      "(fixtures/<documentType-plural>/<file>). Leave a field null only if it is genuinely absent from the " +
      "document. For lineItems, push one object per row using the keys listed in lineItemFieldsHint " +
      "(e.g. {\"description\": \"Widget\", \"quantity\": \"2\", \"unit_price\": \"5.00\", \"amount\": \"10.00\"}). " +
      "At least 20 documents should be labeled before `pnpm eval` numbers are meaningful (BUILD-SPEC.md Phase 4).",
    documents,
  };

  await writeFile(LABELS_PATH, JSON.stringify(labelsFile, null, 2) + "\n");
  console.log(`Wrote ${documents.length} fixture entries to ${LABELS_PATH}`);

  const labeledCount = documents.filter((d) => Object.values(d.fields).some((v) => v !== null)).length;
  console.log(`Documents with at least one non-null field so far: ${labeledCount}`);
}

async function loadExisting(): Promise<LabelDocument[]> {
  try {
    const raw = await readFile(LABELS_PATH, "utf-8");
    const parsed = JSON.parse(raw) as LabelsFile;
    return parsed.documents ?? [];
  } catch {
    return [];
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
