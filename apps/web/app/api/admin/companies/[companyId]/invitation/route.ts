import { NextResponse } from "next/server";
import { z } from "zod";
import { authedRoute, limit, readJson } from "../../../../../../lib/http";
import { EmailAddress } from "../../../../../../lib/input";
import { replaceOwnerInvitation } from "../../../../../../lib/operator";

const Body = z.object({ email: EmailAddress });

export const POST = authedRoute<{ companyId: string }>(
  async ({ req, params, session }) => {
    await limit(`admin-invite:${session.userId}`, { limit: 30, windowSeconds: 3600 }, "Too many invitations. Try again in an hour.");
    const { email } = await readJson(req, Body);
    return NextResponse.json(await replaceOwnerInvitation({ companyId: params.companyId, email }), { status: 201 });
  },
  { operator: true },
);
