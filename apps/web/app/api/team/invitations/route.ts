import { NextResponse } from "next/server";
import { z } from "zod";
import { withTenant } from "@dep/db";
import { recordAudit } from "@dep/review";
import { authedRoute, limit, readJson } from "../../../../lib/http";
import { EmailAddress } from "../../../../lib/input";
import { createInvitation } from "../../../../lib/team";

const Body = z.object({ email: EmailAddress, role: z.enum(["OWNER", "REVIEWER"]) });

export const POST = authedRoute(
  async ({ req, session }) => {
    await limit(`invite:${session.tenantId}`, { limit: 20, windowSeconds: 3600 }, "Too many invitations. Try again in an hour.");
    const { email, role } = await readJson(req, Body);
    const invitation = await createInvitation({
      tenantId: session.tenantId,
      companyName: session.companyName,
      email,
      role,
      invitedById: session.userId,
    });
    await withTenant(session.tenantId, (tx) =>
      recordAudit(tx, { tenantId: session.tenantId, action: "team.invited", actor: session.email, detail: { role } }),
    );
    // The link is only shown when it could not be emailed, so the owner can pass it on.
    return NextResponse.json(
      { emailed: invitation.emailed, ...(invitation.emailed ? {} : { url: invitation.url }) },
      { status: 201 },
    );
  },
  { role: "OWNER" },
);
