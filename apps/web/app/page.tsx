import Link from "next/link";

export default function HomePage() {
  return (
    <main style={{ padding: 24, fontFamily: "sans-serif" }}>
      <h1>Document Extraction Pipeline</h1>
      <p>
        Upload and schema-editor UI are not built yet. The Phase 5 review queue is live at{" "}
        <Link href="/review">/review</Link> — pass <code>?tenantId=...</code>, or run{" "}
        <code>pnpm --filter web seed:review-demo</code> for a demo tenant.
      </p>
    </main>
  );
}
