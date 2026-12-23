import { NextResponse } from "next/server";
import { withTenant } from "@dep/db";
import { recordAudit } from "@dep/review";
import { authedRoute } from "../../../../../lib/http";
import { removeMember } from "../../../../../lib/team";

export const DELETE = authedRoute<{ userId: string }>(
  async ({ params, session }) => {
    const removed = await removeMember({
      tenantId: session.tenantId,
      userId: params.userId,
      actingUserId: session.userId,
    });
    await withTenant(session.tenantId, (tx) =>
      recordAudit(tx, {
        tenantId: session.tenantId,
        action: "team.removed",
        actor: session.email,
        detail: { member: removed.email },
      }),
    );
    return NextResponse.json({ ok: true });
  },
  { role: "OWNER" },
);
