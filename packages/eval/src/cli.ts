import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runEval } from "./index.js";
import { report } from "./report.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MISTAKES = path.join(ROOT, "packages/eval/.eval-output/mistakes.json");

const run = await runEval(undefined, (done, total) => process.stderr.write(`\rRead ${done} of ${total}`));
if (run.results.length === 0) {
  console.log(`No accuracy numbers: none of the ${run.notLabelled + run.notAllowed} sample invoices can be measured yet.`);
  console.log("Type in the correct answers with `pnpm label`.");
} else {
  const text = report(run, new Date().toISOString().slice(0, 10));
  console.log(`\n${text}`);
  if (process.argv.includes("--save")) await writeFile(path.join(ROOT, "docs/ACCURACY.md"), text);

  // For improving the reader. Held-back invoices are left out on purpose: looking at them would spoil the test.
  const mistakes = run.results
    .filter((r) => !r.heldBack)
    .map((r) => ({ file: r.file, failure: r.failure, fields: r.fields.filter((f) => !["right", "blank"].includes(f.verdict)), lines: r.lines }));
  await mkdir(path.dirname(MISTAKES), { recursive: true });
  await writeFile(MISTAKES, JSON.stringify(mistakes, null, 2));
  console.log(`Mistakes in the tuning set: ${path.relative(process.cwd(), MISTAKES)}`);
}
