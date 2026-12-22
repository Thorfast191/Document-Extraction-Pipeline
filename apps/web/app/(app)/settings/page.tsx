import type { Metadata } from "next";
import { authDb } from "@dep/db";
import { requirePageSession } from "../../../lib/session";
import { Team } from "./team";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const session = await requirePageSession();
  const { tenantId } = session;
  const [members, invitations] = await Promise.all([
    authDb().membership.findMany({ where: { tenantId }, include: { user: true }, orderBy: { createdAt: "asc" } }),
    authDb().invitation.findMany({
      where: { tenantId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  return (
    <>
      <h1>Settings</h1>
      <Team
        isOwner={session.role === "OWNER"}
        ownUserId={session.userId}
        members={members.map((m) => ({ userId: m.userId, name: m.user.name, email: m.user.email, role: m.role }))}
        invitations={invitations.map((i) => ({ id: i.id, email: i.email, role: i.role }))}
      />
    </>
  );
}
