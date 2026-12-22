import { createHash, randomBytes, randomUUID } from "node:crypto";
import { authDb, type MemberRole } from "@dep/db";
import { getAuth } from "./auth";
import { sendEmail } from "./email";
import { appUrl } from "./env";
import { ApiError } from "./http";

const INVITATION_DAYS = 7;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Same message for every reason, so the link cannot be used to find out which accounts exist. */
const INVALID = () =>
  new ApiError(400, "This invitation is not valid any more. Ask the person who invited you for a new one.");

export async function createInvitation(input: {
  tenantId: string;
  companyName: string;
  email: string;
  role: MemberRole;
  /** Null when the operator invites a new company's first owner. */
  invitedById: string | null;
}): Promise<{ id: string; url: string; emailed: boolean }> {
  const email = normalizeEmail(input.email);
  const already = await authDb().membership.findFirst({ where: { tenantId: input.tenantId, user: { email } } });
  if (already) throw new ApiError(409, "This person is already in your team.");

  const token = randomBytes(32).toString("base64url");
  const invitation = await authDb().$transaction(async (tx) => {
    // A new invitation replaces any earlier one for the same person.
    await tx.invitation.updateMany({
      where: { tenantId: input.tenantId, email, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return tx.invitation.create({
      data: {
        tenantId: input.tenantId,
        email,
        role: input.role,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + INVITATION_DAYS * 86_400_000),
        invitedById: input.invitedById,
      },
    });
  });

  // After the # so that the token is never sent to a server or written to an access log.
  const url = `${appUrl().origin}/invite#${token}`;
  const emailed = await sendEmail({
    to: email,
    subject: `Join ${input.companyName.replace(/[\r\n]+/g, " ")} on Invoice Inbox`,
    text: `You have been invited to help process invoices for ${input.companyName}.\n\nSet up your account (the link works for ${INVITATION_DAYS} days):\n${url}\n`,
  });
  return { id: invitation.id, url, emailed };
}

async function findOpenInvitation(token: string) {
  const invitation = await authDb().invitation.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { tenant: true },
  });
  if (!invitation || invitation.acceptedAt || invitation.revokedAt || invitation.expiresAt <= new Date()) throw INVALID();
  return invitation;
}

export async function lookUpInvitation(token: string): Promise<{ companyName: string; email: string }> {
  const invitation = await findOpenInvitation(token);
  return { companyName: invitation.tenant.name, email: invitation.email };
}

/** Creates the user, their password and their membership together, and uses up the invitation. */
export async function acceptInvitation(input: { token: string; name: string; password: string }): Promise<{ email: string }> {
  const invitation = await findOpenInvitation(input.token);
  const { password } = await getAuth().$context;
  const passwordHash = await password.hash(input.password);
  const userId = randomUUID();

  await authDb().$transaction(async (tx) => {
    // The conditional update means two simultaneous attempts cannot both succeed.
    const claimed = await tx.invitation.updateMany({
      where: { id: invitation.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      data: { acceptedAt: new Date() },
    });
    if (claimed.count !== 1) throw INVALID();
    if (await tx.user.findUnique({ where: { email: invitation.email } })) throw INVALID();
    await tx.user.create({
      data: {
        id: userId,
        name: input.name,
        email: invitation.email,
        // The token was delivered to this address, or handed over by the owner.
        emailVerified: true,
        accounts: { create: { id: randomUUID(), accountId: userId, providerId: "credential", password: passwordHash } },
        membership: { create: { tenantId: invitation.tenantId, role: invitation.role } },
      },
    });
  });
  return { email: invitation.email };
}

/** Removes a person's login. Their past corrections stay in the audit trail. */
export async function removeMember(input: { tenantId: string; userId: string; actingUserId: string }): Promise<{ email: string }> {
  if (input.userId === input.actingUserId) throw new ApiError(400, "You cannot remove yourself.");
  const membership = await authDb().membership.findFirst({
    where: { userId: input.userId, tenantId: input.tenantId },
    include: { user: true },
  });
  if (!membership) throw new ApiError(404, "Not found.");
  await authDb().user.delete({ where: { id: input.userId } });
  return { email: membership.user.email };
}
