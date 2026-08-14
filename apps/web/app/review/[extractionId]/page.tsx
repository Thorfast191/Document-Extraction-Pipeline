import ReviewWorkspaceClient from "./workspace-client";

export default function ReviewExtractionPage({
  params,
  searchParams,
}: {
  params: { extractionId: string };
  searchParams: { tenantId?: string; reviewItemId?: string };
}) {
  if (!searchParams.tenantId || !searchParams.reviewItemId) {
    return <p style={{ padding: 24 }}>Missing tenantId or reviewItemId query params.</p>;
  }

  return (
    <ReviewWorkspaceClient
      extractionId={params.extractionId}
      tenantId={searchParams.tenantId}
      reviewItemId={searchParams.reviewItemId}
    />
  );
}
