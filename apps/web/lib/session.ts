import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { authDb, type MemberRole } from "@dep/db";
import { getAuth } from "./auth";

/** The only place a request's company and user come from. Never the URL, body or a header. */
export interface SessionContext {
  userId: string;
  email: string;
  name: string;
  tenantId: string;
  companyName: string;
  role: MemberRole;
  /** Runs the service, and may open the admin pages. Looked up on every request, so taking it away works at once. */
  isOperator: boolean;
}

export async function getSession(requestHeaders: Headers): Promise<SessionContext | null> {
  const session = await getAuth().api.getSession({ headers: requestHeaders });
  if (!session) return null;
  const membership = await authDb().membership.findUnique({
    where: { userId: session.user.id },
    include: { tenant: true, user: { select: { operator: true } } },
  });
  if (!membership) return null;
  return {
    userId: session.user.id,
    email: session.user.email,
    name: session.user.name,
    tenantId: membership.tenantId,
    companyName: membership.tenant.name,
    role: membership.role,
    isOperator: membership.user.operator !== null,
  };
}

/** For pages: returns the session, or sends the visitor to the sign-in page. */
export async function requirePageSession(): Promise<SessionContext> {
  const session = await getSession(await headers());
  if (!session) redirect("/sign-in");
  return session;
}
