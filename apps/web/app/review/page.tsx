import Link from "next/link";
import { listReviewQueue } from "@dep/review";

export default async function ReviewQueuePage({
  searchParams,
}: {
  searchParams: { tenantId?: string };
}) {
  const tenantId = searchParams.tenantId;

  if (!tenantId) {
    return (
      <main style={{ padding: 24, fontFamily: "sans-serif" }}>
        <h1>Review queue</h1>
        <p>
          Pass <code>?tenantId=...</code> to view a queue. Run{" "}
          <code>pnpm --filter web seed:review-demo</code> to seed a demo tenant with one real, fully-parsed
          document ready for review.
        </p>
      </main>
    );
  }

  const items = await listReviewQueue(tenantId);

  return (
    <main style={{ padding: 24, fontFamily: "sans-serif" }}>
      <h1>Review queue</h1>
      {items.length === 0 && <p>Nothing pending.</p>}
      <ol>
        {items.map((item) => (
          <li key={item.reviewItemId} style={{ marginBottom: 8 }}>
            <Link href={`/review/${item.extractionId}?tenantId=${tenantId}&reviewItemId=${item.reviewItemId}`}>
              {item.originalFilename}
            </Link>
            {" — priority "}
            {item.priority}
          </li>
        ))}
      </ol>
    </main>
  );
}
