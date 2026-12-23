import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDocumentDetail, reviewNeighbours } from "../../../../lib/documents";
import { requirePageSession } from "../../../../lib/session";
import { Review } from "./review";

export const metadata: Metadata = { title: "Review invoice" };

export default async function DocumentPage({ params }: { params: Promise<{ documentId: string }> }) {
  const { tenantId } = await requirePageSession();
  const { documentId } = await params;
  const [document, neighbours] = await Promise.all([
    getDocumentDetail(tenantId, documentId),
    reviewNeighbours(tenantId, documentId),
  ]);
  if (!document) notFound();
  return <Review key={document.id} initial={document} neighbours={neighbours} />;
}
