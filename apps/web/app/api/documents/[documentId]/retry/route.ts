import { NextResponse } from "next/server";
import { retryDocument } from "../../../../../lib/documents";
import { ApiError, authedRoute, limit, notFound } from "../../../../../lib/http";

/** Puts a file that could not be read back in line. */
export const POST = authedRoute<{ documentId: string }>(async ({ params, session }) => {
  await limit(`retry:${session.tenantId}`, { limit: 60, windowSeconds: 600 });
  const result = await retryDocument({ tenantId: session.tenantId, documentId: params.documentId, retriedBy: session.email });
  if (result === "NOT_FOUND") throw notFound();
  if (result === "NOT_FAILED") throw new ApiError(409, "This file is not waiting for a retry. Reload the page.");
  return NextResponse.json({ ok: true });
});
