import { NextResponse } from "next/server";
import { z } from "zod";
import { recordCorrection } from "@dep/review";
import { authedRoute, readJson } from "../../../../../lib/http";
import { reviewError } from "../../../../../lib/review-errors";

const Body = z.object({
  valueId: z.string().min(1).max(64),
  value: z.string().max(2000, "This value is too long.").nullable(),
});

export const POST = authedRoute<{ documentId: string }>(async ({ req, params, session }) => {
  const { valueId, value } = await readJson(req, Body);
  const result = await recordCorrection({
    tenantId: session.tenantId,
    documentId: params.documentId,
    valueId,
    correctedValue: value,
    correctedBy: session.email,
  });
  if (!result.ok) throw reviewError(result);
  return NextResponse.json({ ok: true });
});
