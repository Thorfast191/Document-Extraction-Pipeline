import { NextResponse } from "next/server";
import { reopenDocument } from "@dep/review";
import { authedRoute } from "../../../../../lib/http";
import { reviewError } from "../../../../../lib/review-errors";

export const POST = authedRoute<{ documentId: string }>(async ({ params, session }) => {
  const result = await reopenDocument({
    tenantId: session.tenantId,
    documentId: params.documentId,
    reopenedBy: session.email,
  });
  if (!result.ok) throw reviewError(result);
  return NextResponse.json({ ok: true });
});
