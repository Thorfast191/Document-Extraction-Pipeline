import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { aiSettings, readDocument, LlmCallError } from "@dep/extract";
import { parseDocumentIsolated } from "@dep/parse";
import { INVOICE_FIELDS } from "@dep/schema";
import { compareRows, compareValue, type Verdict } from "./compare.js";
import { loadSamples, type Sample, type SampleFolders } from "./labels.js";

/** How the product did on one invoice, next to what a person says is on it. */
export interface SampleResult {
  file: string;
  isPrivate: boolean;
  heldBack: boolean;
  fields: Array<{ key: string; verdict: Verdict; expected: string | null; read: string | null }>;
  lines: Array<"right" | "wrong" | "missed" | "invented">;
  cells: Array<{ key: string; verdict: Verdict }>;
  /** Would skip review if auto-approval were on. */
  autoApproved: boolean;
  costUsd: number;
  seconds: number;
  /** Set when the file could not be read at all. Every value then counts as missed. */
  failure: string | null;
}

export interface EvalRun {
  model: string;
  results: SampleResult[];
  notLabelled: number;
  /** Private samples left out because customer files may not go to the hosted model yet. */
  notAllowed: number;
}

const HEADER = INVOICE_FIELDS.filter((f) => !f.isLineItem);
const COLUMNS = INVOICE_FIELDS.filter((f) => f.isLineItem);
const MIME: Record<string, string> = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };

/** Reads every labelled sample with the same code the worker uses, and compares. */
export async function runEval(folders?: SampleFolders, onProgress?: (done: number, total: number) => void): Promise<EvalRun> {
  const settings = aiSettings();
  const samples = await loadSamples(folders);
  const labelled = samples.filter((s) => s.label.done);
  const allowed = labelled.filter((s) => !s.isPrivate || !settings.hosted || process.env.HOSTED_AI_DOCUMENTS === "all");

  const results: SampleResult[] = [];
  const queue = [...allowed];
  // A hosted service can read several at once. A local model only gets slower.
  await Promise.all(
    Array.from({ length: settings.hosted ? 4 : 1 }, async () => {
      for (let sample = queue.shift(); sample; sample = queue.shift()) {
        results.push(await readSample(sample));
        onProgress?.(results.length, allowed.length);
      }
    }),
  );
  return {
    model: settings.model,
    results: results.sort((a, b) => a.file.localeCompare(b.file)),
    notLabelled: samples.length - labelled.length,
    notAllowed: labelled.length - allowed.length,
  };
}

async function readSample({ path: file, isPrivate, label }: Sample): Promise<SampleResult> {
  const outputDir = await mkdtemp(path.join(os.tmpdir(), "eval-"));
  const started = Date.now();
  let costUsd = 0;
  const finish = (read: Record<string, string | null>, rows: Array<Record<string, string | null>>, autoApproved: boolean, failure: string | null) => ({
    file: label.file,
    isPrivate,
    heldBack: label.heldBack,
    fields: HEADER.map((f) => {
      const [expected, value] = [label.fields[f.key] ?? null, read[f.key] ?? null];
      return { key: f.key, verdict: compareValue(f, expected, value), expected, read: value };
    }),
    ...compareRows(COLUMNS, label.lineItems, rows),
    autoApproved,
    costUsd,
    seconds: (Date.now() - started) / 1000,
    failure,
  });
  try {
    const mimeType = MIME[path.extname(file).toLowerCase()] ?? "";
    const outcome = await parseDocumentIsolated({ storageUri: file, mimeType, outputDir }, { timeoutMs: 120_000 });
    if (!outcome.ok) return finish({}, [], false, outcome.kind);
    const reading = await readDocument({
      parsed: outcome.document,
      fields: INVOICE_FIELDS,
      documentTypeKey: "invoice",
      documentTypeLabel: "Invoice",
      onCall: ({ call }) => {
        costUsd += call.costUsd;
      },
    });
    return finish(
      Object.fromEntries([...reading.fields].map(([key, v]) => [key, v.value])),
      reading.lineItems.map((row) => Object.fromEntries(row.values.map((v) => [v.fieldKey, v.value]))),
      reading.clearsEveryCheck,
      null,
    );
  } catch (err) {
    if (!(err instanceof LlmCallError)) throw err;
    // The service being away says nothing about accuracy, so it must not end up in the numbers.
    if (err.temporary) throw new Error("The AI model could not be reached. Nothing was measured.", { cause: err });
    costUsd += err.costUsd;
    return finish({}, [], false, "MODEL_FAILED");
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
}

export interface Score {
  right: number;
  /** Everything except values that are neither on the invoice nor read. */
  counted: number;
}

export interface Summary {
  invoices: number;
  perField: Array<{ key: string; label: string; score: Score; wrong: number; missed: number; invented: number }>;
  lines: Score;
  cells: Score;
  autoApproved: number;
  /** Auto-approved although at least one value is not right. The number that matters most. */
  silentlyWrong: number;
  silentlyWrongTotals: number;
  costUsd: number;
  seconds: number;
}

export function summarise(results: SampleResult[]): Summary {
  const all = results.flatMap((r) => r.fields);
  const lines = results.flatMap((r) => r.lines);
  const cells = results.flatMap((r) => r.cells).filter((c) => c.verdict !== "blank");
  const approved = results.filter((r) => r.autoApproved);
  const ok = (verdict: Verdict) => verdict === "right" || verdict === "blank";
  return {
    invoices: results.length,
    perField: HEADER.map(({ key, label }) => {
      const count = (verdict: Verdict) => all.filter((f) => f.key === key && f.verdict === verdict).length;
      const [right, wrong, missed, invented] = [count("right"), count("wrong"), count("missed"), count("invented")];
      return { key, label, score: { right, counted: right + wrong + missed + invented }, wrong, missed, invented };
    }),
    lines: { right: lines.filter((l) => l === "right").length, counted: lines.length },
    cells: { right: cells.filter((c) => c.verdict === "right").length, counted: cells.length },
    autoApproved: approved.length,
    silentlyWrong: approved.filter((r) => r.fields.some((f) => !ok(f.verdict)) || r.lines.some((l) => l !== "right")).length,
    silentlyWrongTotals: approved.filter((r) => r.fields.some((f) => f.key === "total_amount" && !ok(f.verdict))).length,
    costUsd: results.reduce((sum, r) => sum + r.costUsd, 0),
    seconds: results.reduce((sum, r) => sum + r.seconds, 0),
  };
}
