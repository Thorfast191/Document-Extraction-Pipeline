import { runEval, type EvalReport } from "./index.js";
import type { DocumentTypeKey } from "./fixture-schemas.js";

const TYPES: DocumentTypeKey[] = ["invoice", "purchase_order", "receipt"];

async function main() {
  const reports: EvalReport[] = [];
  for (const type of TYPES) {
    console.log(`\n=== ${type} ===`);
    const report = await runEval(type);
    reports.push(report);
    printReport(report);
  }
}

function printReport(report: EvalReport) {
  console.log(
    `documents evaluated: ${report.documentsEvaluated} (skipped unlabeled: ${report.documentsSkippedUnlabeled})`,
  );
  if (report.documentsEvaluated === 0) {
    console.log("No labeled documents for this type yet — see fixtures/labels.json.");
    return;
  }
  console.log("field                 precision  recall  grounding  labeled-n");
  for (const f of report.perField) {
    console.log(
      `${f.fieldKey.padEnd(20)}  ${pct(f.precision).padStart(8)}  ${pct(f.recall).padStart(5)}  ${pct(f.groundingRate).padStart(8)}  ${String(f.sampleSize).padStart(8)}`,
    );
  }
  console.log(`STP-rate (simplified proxy, not the full Phase 5 formula): ${pct(report.stpRateSimplified)}`);
}

function pct(n: number): string {
  return `${(n * 100).toFixed(0)}%`;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exit(1);
});
