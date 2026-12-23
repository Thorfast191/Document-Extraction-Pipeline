import { NextResponse } from "next/server";
import { z } from "zod";
import { renameCompany } from "../../../lib/account";
import { authedRoute, readJson } from "../../../lib/http";

const Body = z.object({
  companyName: z
    .string()
    .transform((name) => name.replace(/\p{C}/gu, "").trim())
    .pipe(z.string().min(1, "Enter a company name.").max(100, "Use at most 100 characters.")),
});

export const PATCH = authedRoute(
  async ({ req, session }) => {
    const { companyName } = await readJson(req, Body);
    await renameCompany({ tenantId: session.tenantId, name: companyName, renamedBy: session.email });
    return NextResponse.json({ ok: true });
  },
  { role: "OWNER" },
);
