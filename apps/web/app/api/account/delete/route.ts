import { NextResponse } from "next/server";
import { z } from "zod";
import { deleteAccount } from "../../../../lib/account";
import { authedRoute, limit, readJson } from "../../../../lib/http";

const Body = z.object({ companyName: z.string().max(200), password: z.string().min(1, "Enter your password.").max(128) });

/** Deletes the whole company. Asks for the password again, so an unlocked computer is not enough. */
export const POST = authedRoute(
  async ({ req, session }) => {
    await limit(`account-delete:${session.userId}`, { limit: 5, windowSeconds: 900 }, "Too many tries. Wait 15 minutes.");
    const { companyName, password } = await readJson(req, Body);
    await deleteAccount({ tenantId: session.tenantId, userId: session.userId, companyName, password });
    return NextResponse.json({ ok: true });
  },
  { role: "OWNER" },
);
