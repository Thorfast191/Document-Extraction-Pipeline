import { summarise, type EvalRun, type Score, type Summary } from "./index.js";

/** The report for docs/ACCURACY.md. Holds no values and no names of private files. */
export function report(run: EvalRun, date: string): string {
  const sets = [
    { name: "Held back", summary: summarise(run.results.filter((r) => r.heldBack)) },
    { name: "Used for tuning", summary: summarise(run.results.filter((r) => !r.heldBack)) },
  ].filter((s) => s.summary.invoices > 0);
  return [
    "# Accuracy",
    "",
    "Written by `pnpm eval --save`. Do not edit by hand. How values are compared: `docs/COMPARISON-RULES.md`.",
    "",
    `- Date: ${date}`,
    `- Model: ${run.model}`,
    `- Invoices measured: ${run.results.length} (${sets.map((s) => `${s.name.toLowerCase()}: ${s.summary.invoices}`).join(", ")})`,
    `- Invoices without correct answers yet: ${run.notLabelled}`,
    ...(run.notAllowed > 0 ? [`- Private invoices left out, because they may not be sent to this model yet: ${run.notAllowed}`] : []),
    "",
    "Only the held-back set is a fair measure. The other set was looked at while improving the reader.",
    ...sets.flatMap(({ name, summary }) => ["", `## ${name}`, "", ...section(summary)]),
    "",
  ].join("\n");
}

function section(s: Summary): string[] {
  const flagged = s.invoices - s.autoApproved;
  return [
    `**Wrong totals that would have been approved without a person: ${s.silentlyWrongTotals}** (target: 0)`,
    "",
    "| | Result | Target |",
    "|---|---|---|",
    `| Total amount right | ${percent(s.perField.find((f) => f.key === "total_amount")?.score)} | 95% |`,
    `| Lines completely right | ${percent(s.lines)} | 90% |`,
    `| Single values in lines right | ${percent(s.cells)} | |`,
    `| Invoices needing no human touch | ${percent({ right: s.autoApproved, counted: s.invoices })} | |`,
    `| Of those, with any wrong value | ${s.silentlyWrong} of ${s.autoApproved} | 0 |`,
    `| Invoices sent to a person | ${flagged} of ${s.invoices} | |`,
    `| AI cost per invoice | $${(s.costUsd / s.invoices).toFixed(4)} | |`,
    `| Time per invoice | ${(s.seconds / s.invoices).toFixed(1)} s | 30 s |`,
    "",
    "| Field | Right | Wrong | Missed | Invented |",
    "|---|---|---|---|---|",
    ...s.perField.map((f) => `| ${f.label} | ${percent(f.score)} | ${f.wrong} | ${f.missed} | ${f.invented} |`),
  ];
}

/** Always with the counts: "100%" of 3 invoices means little. */
function percent(score: Score | undefined): string {
  if (!score || score.counted === 0) return "not measured";
  return `${((score.right / score.counted) * 100).toFixed(1)}% (${score.right} of ${score.counted})`;
}
