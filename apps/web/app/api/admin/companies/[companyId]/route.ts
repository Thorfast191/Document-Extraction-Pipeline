import { NextResponse } from "next/server";
import { z } from "zod";
import { authedRoute, readJson } from "../../../../../lib/http";
import { setAiLimit } from "../../../../../lib/operator";

const TEXT = "Enter an amount from 0 to 100,000 dollars, or leave it empty for the normal limit.";
const Body = z.object({ monthlyLimitUsd: z.number(TEXT).min(0, TEXT).max(100_000, TEXT).nullable() });

export const PATCH = authedRoute<{ companyId: string }>(
  async ({ req, params, session }) => {
    const { monthlyLimitUsd } = await readJson(req, Body);
    await setAiLimit({ companyId: params.companyId, monthlyLimitUsd, changedBy: session.email });
    return NextResponse.json({ ok: true });
  },
  { operator: true },
);
