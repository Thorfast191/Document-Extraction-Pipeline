import { NextResponse } from "next/server";
import { z } from "zod";
import { authedRoute, limit, readJson } from "../../../../lib/http";
import { CompanyName, EmailAddress } from "../../../../lib/input";
import { addCompany } from "../../../../lib/operator";

const Body = z.object({ name: CompanyName, ownerEmail: EmailAddress });

export const POST = authedRoute(
  async ({ req, session }) => {
    await limit(`admin-invite:${session.userId}`, { limit: 30, windowSeconds: 3600 }, "Too many invitations. Try again in an hour.");
    const { name, ownerEmail } = await readJson(req, Body);
    return NextResponse.json(await addCompany({ name, ownerEmail, addedBy: session.email }), { status: 201 });
  },
  { operator: true },
);
