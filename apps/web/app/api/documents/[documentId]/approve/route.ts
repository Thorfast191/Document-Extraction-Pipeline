import { NextResponse } from "next/server";
import { z } from "zod";
import { approveDocument } from "@dep/review";
import { authedRoute, readJson } from "../../../../../lib/http";
import { reviewError } from "../../../../../lib/review-errors";

const Body = z.object({ acknowledgeIssues: z.boolean().default(false) });

export const POST = authedRoute<{ documentId: string }>(async ({ req, params, session }) => {
  const { acknowledgeIssues } = await readJson(req, Body);
  const result = await approveDocument({
    tenantId: session.tenantId,
    documentId: params.documentId,
    approvedBy: session.email,
    acknowledgeIssues,
  });
  if (!result.ok) throw reviewError(result);
  return NextResponse.json({ ok: true });
});
