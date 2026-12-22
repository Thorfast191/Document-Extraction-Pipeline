import { NextResponse } from "next/server";
import { authDb } from "@dep/db";
import { authedRoute, notFound } from "../../../../../lib/http";

export const DELETE = authedRoute<{ invitationId: string }>(
  async ({ params, session }) => {
    const { count } = await authDb().invitation.updateMany({
      where: { id: params.invitationId, tenantId: session.tenantId, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count === 0) throw notFound();
    return NextResponse.json({ ok: true });
  },
  { role: "OWNER" },
);
