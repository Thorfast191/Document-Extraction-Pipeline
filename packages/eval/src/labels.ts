import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** The correct answers for one invoice, typed in by a person who read it. Never by a model. */
export interface Label {
  documentType: "invoice";
  file: string;
  /** null: not on this invoice. Only means something once `done` is true. */
  fields: Record<string, string | null>;
  lineItems: Array<Record<string, string | null>>;
  done: boolean;
  /** Kept apart: never looked at while improving the reader, so its result is honest. */
  heldBack: boolean;
}

export interface Sample {
  path: string;
  /** From private-samples/, which git ignores. Only sent to a hosted AI service when customer files may be. */
  isPrivate: boolean;
  label: Label;
}

export interface SampleFolders {
  /** Holds labels.json and the folder with invoices. */
  fixtures: string;
  privateSamples: string;
}

const FOLDERS: SampleFolders = { fixtures: path.join(ROOT, "fixtures"), privateSamples: path.join(ROOT, "private-samples") };

const READABLE = /\.(pdf|png|jpe?g)$/i;

/** Every sample invoice, with what has been filled in so far. */
export async function loadSamples(folders: SampleFolders = FOLDERS): Promise<Sample[]> {
  const samples: Sample[] = [];
  for (const isPrivate of [false, true]) {
    const dir = isPrivate ? folders.privateSamples : path.join(folders.fixtures, "invoices");
    if (!existsSync(dir)) continue;
    const saved = (await readLabels(labelsPath(folders, isPrivate))).documents;
    for (const file of (await readdir(dir)).filter((f) => READABLE.test(f)).sort((a, b) => a.localeCompare(b))) {
      const known = saved.find((d) => d.documentType === "invoice" && d.file === file) as Partial<Label> | undefined;
      samples.push({
        path: path.join(dir, file),
        isPrivate,
        label: {
          documentType: "invoice",
          file,
          fields: known?.fields ?? {},
          lineItems: known?.lineItems ?? [],
          done: known?.done ?? false,
          heldBack: known?.heldBack ?? isHeldBack(file),
        },
      });
    }
  }
  return samples;
}

export async function saveLabel(sample: Sample, folders: SampleFolders = FOLDERS): Promise<void> {
  const target = labelsPath(folders, sample.isPrivate);
  const labels = await readLabels(target);
  const at = labels.documents.findIndex((d) => d.documentType === "invoice" && d.file === sample.label.file);
  if (at === -1) labels.documents.push(sample.label);
  else labels.documents[at] = sample.label;
  // Written next to it first, so a crash halfway never costs the answers typed so far.
  await writeFile(`${target}.tmp`, `${JSON.stringify(labels, null, 2)}\n`);
  await rename(`${target}.tmp`, target);
}

interface LabelsFile {
  instructions?: string;
  documents: Array<{ documentType: string; file: string }>;
}

async function readLabels(file: string): Promise<LabelsFile> {
  return existsSync(file) ? (JSON.parse(await readFile(file, "utf8")) as LabelsFile) : { documents: [] };
}

const labelsPath = (folders: SampleFolders, isPrivate: boolean) =>
  path.join(isPrivate ? folders.privateSamples : folders.fixtures, "labels.json");

/** Decided by the file name alone, so nobody picks which invoices are the test. About 2 in 5. */
function isHeldBack(file: string): boolean {
  return (createHash("sha256").update(file).digest()[0] ?? 0) < 102;
}
