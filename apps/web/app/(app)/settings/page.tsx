import type { Metadata } from "next";
import { authDb, withTenant } from "@dep/db";
import { currentMonth } from "../../../lib/ai-budget";
import { requirePageSession } from "../../../lib/session";
import { Account } from "./account";
import { Company } from "./company";
import { Team } from "./team";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const session = await requirePageSession();
  const { tenantId } = session;
  const month = currentMonth();
  const [usage, members, invitations] = await Promise.all([
    withTenant(tenantId, (tx) => tx.aiSpending.findUnique({ where: { tenantId_month: { tenantId, month } } })),
    authDb().membership.findMany({ where: { tenantId }, include: { user: true }, orderBy: { createdAt: "asc" } }),
    authDb().invitation.findMany({
      where: { tenantId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  return (
    <>
      <h1>Settings</h1>
      <Company isOwner={session.role === "OWNER"} name={session.companyName} readThisMonth={usage?.documents ?? 0} />
      <Team
        isOwner={session.role === "OWNER"}
        ownUserId={session.userId}
        members={members.map((m) => ({ userId: m.userId, name: m.user.name, email: m.user.email, role: m.role }))}
        invitations={invitations.map((i) => ({ id: i.id, email: i.email, role: i.role }))}
      />
      {session.role === "OWNER" && <Account companyName={session.companyName} />}
    </>
  );
}
