import { NextResponse } from "next/server";
import { z } from "zod";
import { renameCompany } from "../../../lib/account";
import { authedRoute, readJson } from "../../../lib/http";
import { CompanyName } from "../../../lib/input";

const Body = z.object({ companyName: CompanyName });

export const PATCH = authedRoute(
  async ({ req, session }) => {
    const { companyName } = await readJson(req, Body);
    await renameCompany({ tenantId: session.tenantId, name: companyName, renamedBy: session.email });
    return NextResponse.json({ ok: true });
  },
  { role: "OWNER" },
);
