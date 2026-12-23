import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { authDb } from "@dep/db";
import type { Email } from "../../lib/email";
import { cookiesFrom, closeAll, makeCompany, noParams, ORIGIN, PASSWORD, removeCompany, request, signIn, type Company } from "../../test/harness";
import { getAuth } from "../../lib/auth";
import { createInvitation, hashToken } from "../../lib/team";
import { POST as forgotRoute } from "./auth/forgot-password/route";
import { POST as resetRoute } from "./auth/reset-password/route";
import { POST as signInRoute } from "./auth/sign-in/route";
import { POST as signOutRoute } from "./auth/sign-out/route";
import { GET as listRoute } from "./documents/route";
import { POST as acceptRoute } from "./invitations/accept/route";
import { POST as lookupRoute } from "./invitations/lookup/route";

const sent: Email[] = [];
vi.mock("../../lib/email", () => ({
  sendEmail: (email: Email) => {
    sent.push(email);
    return Promise.resolve(true);
  },
}));

const post = (json: unknown, options: { cookie?: string; origin?: string | null; ip?: string } = {}) =>
  request("/api/x", { method: "POST", json, ...options });
const canUseApp = async (cookie: string) => (await listRoute(request("/api/documents", { cookie }), noParams)).status === 200;
const linkToken = (email?: Email) => /#(\S+)/.exec(email?.text ?? "")?.[1] ?? "";

describe("accounts", () => {
  let company: Company;
  beforeAll(async () => {
    company = await makeCompany("Accounts Test");
  });
  beforeEach(() => {
    sent.length = 0;
  });
  afterAll(async () => {
    await removeCompany(company.tenantId);
    await closeAll();
  });

  async function invite(email = `new-${randomUUID()}@example.test`): Promise<{ email: string; token: string }> {
    const { url } = await createInvitation({
      tenantId: company.tenantId,
      companyName: company.name,
      email,
      role: "REVIEWER",
      invitedById: company.owner.userId,
    });
    return { email, token: url.split("#")[1] ?? "" };
  }

  describe("sign in", () => {
    it("sets a cookie that page scripts and other websites cannot use, and never returns the session itself", async () => {
      const res = await signIn(company.owner.email);
      expect(res.status).toBe(200);
      const [cookie = ""] = res.headers.getSetCookie();
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
      expect(cookie).toMatch(/Max-Age=86400/i);
      expect(await res.json()).toEqual({ ok: true });
      expect(await canUseApp(cookiesFrom(res))).toBe(true);
    });

    it("gives the same answer for a wrong password and an unknown email", async () => {
      const wrong = await signIn(company.owner.email, "not the password");
      const unknown = await signIn(`nobody-${randomUUID()}@example.test`, "not the password");
      expect([wrong.status, unknown.status]).toEqual([401, 401]);
      expect(await wrong.text()).toBe(await unknown.text());
      expect(wrong.headers.getSetCookie()).toEqual([]);
    });

    it.each(["known", "unknown"])("stops guessing after 10 tries at a %s email, from any address", async (kind) => {
      const { email } = await invite();
      if (kind === "known") await acceptRoute(post({ token: (await invite(email)).token, name: "N", password: PASSWORD }), noParams);
      const statuses: number[] = [];
      for (let i = 0; i < 12; i++) statuses.push((await signIn(email, "wrong wrong wrong")).status);
      expect(statuses.filter((s) => s === 401).length).toBe(kind === "known" ? 9 : 10); // accepting signs in once
      expect(statuses.at(-1)).toBe(429);
      expect((await signIn(email)).status).toBe(429);
    });

    it("stops one address that tries many emails", async () => {
      const ip = `192.0.2.${Math.floor(Math.random() * 250)}`;
      await authDb().rateLimit.deleteMany({ where: { key: { contains: ip } } });
      const statuses = await Promise.all(
        Array.from({ length: 34 }, () => signInRoute(post({ email: `${randomUUID()}@example.test`, password: "x" }, { ip }), noParams)),
      );
      expect(statuses.filter((r) => r.status === 429).length).toBe(4);
    });

    it("ignores requests from other websites", async () => {
      const body = { email: company.owner.email, password: PASSWORD };
      expect((await signInRoute(post(body, { origin: "https://evil.example" }), noParams)).status).toBe(403);
      expect((await signInRoute(post(body, { origin: null }), noParams)).status).toBe(403);
    });

    it("ends the session on the server when signing out", async () => {
      const cookie = cookiesFrom(await signIn(company.reviewer.email));
      expect(await canUseApp(cookie)).toBe(true);
      expect((await signOutRoute(post({}, { cookie }), noParams)).status).toBe(200);
      expect(await canUseApp(cookie)).toBe(false);
    });

    it("has no public sign-up", async () => {
      const res = await getAuth().handler(
        new Request(`${ORIGIN}/api/auth/sign-up/email`, {
          method: "POST",
          headers: { "Content-Type": "application/json", origin: ORIGIN },
          body: JSON.stringify({ email: "x@example.test", password: PASSWORD, name: "X" }),
        }),
      );
      expect(res.status).toBe(400);
      expect(await authDb().user.findUnique({ where: { email: "x@example.test" } })).toBeNull();
    });
  });

  describe("password reset", () => {
    it("gives the same answer whether or not the email exists", async () => {
      const known = await forgotRoute(post({ email: company.owner.email }), noParams);
      const unknown = await forgotRoute(post({ email: `nobody-${randomUUID()}@example.test` }), noParams);
      expect([known.status, unknown.status]).toEqual([200, 200]);
      expect(await known.text()).toBe(await unknown.text());
      expect(sent.map((e) => e.to)).toEqual([company.owner.email]);
    });

    it("changes the password once, signs out everywhere, and stores the code only as a hash", async () => {
      const { email, token: invitation } = await invite();
      const oldCookie = cookiesFrom(await acceptRoute(post({ token: invitation, name: "R", password: PASSWORD }), noParams));
      expect(await canUseApp(oldCookie)).toBe(true);

      sent.length = 0;
      await forgotRoute(post({ email }), noParams);
      const token = linkToken(sent[0]);
      expect(token).not.toBe("");
      const stored = JSON.stringify(await authDb().verification.findMany());
      expect(stored).not.toContain(token);

      const newPassword = "a brand new long password";
      expect((await resetRoute(post({ token, newPassword: "short" }), noParams)).status).toBe(400);
      expect((await resetRoute(post({ token, newPassword }), noParams)).status).toBe(200);
      expect(await canUseApp(oldCookie)).toBe(false);
      expect((await signIn(email)).status).toBe(401);
      expect((await signIn(email, newPassword)).status).toBe(200);
      expect((await resetRoute(post({ token, newPassword: PASSWORD }), noParams)).status).toBe(400);
    });

    it("refuses an expired code", async () => {
      await forgotRoute(post({ email: company.reviewer.email }), noParams);
      await authDb().verification.updateMany({
        where: { value: company.reviewer.userId },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const res = await resetRoute(post({ token: linkToken(sent[0]), newPassword: "a brand new long password" }), noParams);
      expect(res.status).toBe(400);
      expect((await signIn(company.reviewer.email)).status).toBe(200);
    });
  });

  describe("invitations", () => {
    it("shows who is inviting, creates the account once and signs in", async () => {
      const { email, token } = await invite();
      const lookup = await lookupRoute(post({ token }), noParams);
      expect(await lookup.json()).toEqual({ companyName: "Accounts Test", email });

      const attempts = await Promise.all(
        ["One", "Two", "Three"].map((name) => acceptRoute(post({ token, name, password: PASSWORD }), noParams)),
      );
      expect(attempts.map((r) => r.status).sort()).toEqual([200, 400, 400]);
      const winner = attempts.find((r) => r.status === 200);
      expect(winner && (await canUseApp(cookiesFrom(winner)))).toBe(true);
      expect((await lookupRoute(post({ token }), noParams)).status).toBe(400);

      const user = await authDb().user.findUniqueOrThrow({ where: { email }, include: { membership: true, accounts: true } });
      expect(user.membership).toMatchObject({ tenantId: company.tenantId, role: "REVIEWER" });
      expect(user.accounts[0]?.password).not.toContain(PASSWORD);
    });

    it("refuses links that are wrong, expired, cancelled or replaced", async () => {
      const expired = await invite();
      await authDb().invitation.update({ where: { tokenHash: hashToken(expired.token) }, data: { expiresAt: new Date(0) } });
      const cancelled = await invite();
      await authDb().invitation.update({ where: { tokenHash: hashToken(cancelled.token) }, data: { revokedAt: new Date() } });
      const replaced = await invite();
      await invite(replaced.email);
      const bodies = new Set<string>();
      for (const token of ["made-up", expired.token, cancelled.token, replaced.token]) {
        expect((await lookupRoute(post({ token }), noParams)).status).toBe(400);
        const res = await acceptRoute(post({ token, name: "N", password: PASSWORD }), noParams);
        expect(res.status).toBe(400);
        bodies.add(await res.text());
      }
      expect(bodies.size).toBe(1);
    });

    it("cannot be used to take over an existing account in another company", async () => {
      const other = await makeCompany("Other");
      const { token } = await invite(other.owner.email);
      expect((await acceptRoute(post({ token, name: "N", password: "attacker password 1" }), noParams)).status).toBe(400);
      expect((await signIn(other.owner.email)).status).toBe(200);
      expect((await authDb().membership.findUnique({ where: { userId: other.owner.userId } }))?.tenantId).toBe(other.tenantId);
      await removeCompany(other.tenantId);
    });
  });
});
