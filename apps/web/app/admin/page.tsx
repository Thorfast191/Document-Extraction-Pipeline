import { withTenant } from "@dep/db";

interface DocumentCostRow {
  documentId: string;
  originalFilename: string;
  status: string;
  callCount: number;
  totalCostUsd: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalDurationMs: number;
}

/**
 * Gate 7 (docs/BUILD-SPEC.md): "Cost per document reported in admin." Every
 * LLM call is persisted as an `LlmCall` row (see apps/web/scripts/pipeline.ts)
 * with tenantId/documentId/costUsd/tokens/duration — this aggregates and
 * displays them per document. costUsd is 0 across the board today because
 * inference is local Ollama (packages/extract/src/client.ts); the number is
 * real, just currently always zero, not a placeholder.
 */
export default async function AdminCostPage({
  searchParams,
}: {
  searchParams: { tenantId?: string };
}) {
  const tenantId = searchParams.tenantId;

  if (!tenantId) {
    return (
      <main style={{ padding: 24, fontFamily: "sans-serif" }}>
        <h1>Cost per document</h1>
        <p>
          Pass <code>?tenantId=...</code> to view a report.
        </p>
      </main>
    );
  }

  const documents = await withTenant(tenantId, (tx) =>
    tx.document.findMany({
      orderBy: { uploadedAt: "desc" },
      take: 100,
      include: { llmCalls: true },
    }),
  );

  const rows: DocumentCostRow[] = documents.map((d) => ({
    documentId: d.id,
    originalFilename: d.originalFilename,
    status: d.status,
    callCount: d.llmCalls.length,
    totalCostUsd: d.llmCalls.reduce((sum, c) => sum + c.costUsd, 0),
    totalPromptTokens: d.llmCalls.reduce((sum, c) => sum + (c.promptTokens ?? 0), 0),
    totalCompletionTokens: d.llmCalls.reduce((sum, c) => sum + (c.completionTokens ?? 0), 0),
    totalDurationMs: d.llmCalls.reduce((sum, c) => sum + c.durationMs, 0),
  }));

  const grandTotalCostUsd = rows.reduce((sum, r) => sum + r.totalCostUsd, 0);

  return (
    <main style={{ padding: 24, fontFamily: "sans-serif" }}>
      <h1>Cost per document</h1>
      <p>
        {rows.length} document{rows.length === 1 ? "" : "s"} — total cost ${grandTotalCostUsd.toFixed(4)}
      </p>
      <table style={{ borderCollapse: "collapse", width: "100%" }}>
        <thead>
          <tr>
            {["Document", "Status", "LLM calls", "Prompt tokens", "Completion tokens", "Duration (ms)", "Cost (USD)"].map(
              (h) => (
                <th key={h} style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: "4px 8px" }}>
                  {h}
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.documentId}>
              <td style={{ padding: "4px 8px" }}>{r.originalFilename}</td>
              <td style={{ padding: "4px 8px" }}>{r.status}</td>
              <td style={{ padding: "4px 8px" }}>{r.callCount}</td>
              <td style={{ padding: "4px 8px" }}>{r.totalPromptTokens}</td>
              <td style={{ padding: "4px 8px" }}>{r.totalCompletionTokens}</td>
              <td style={{ padding: "4px 8px" }}>{r.totalDurationMs}</td>
              <td style={{ padding: "4px 8px" }}>${r.totalCostUsd.toFixed(4)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
