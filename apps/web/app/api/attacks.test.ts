import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authDb, withTenant } from "@dep/db";
import { adminPrisma } from "@dep/db/admin";
import {
  addPerson,
  closeAll,
  filesOf,
  makeCompany,
  noParams,
  PASSWORD,
  pngBytes,
  removeCompany,
  request,
  RUNNING_SITE,
  seedDocument,
  snapshot,
  type Company,
  type SeededDocument,
} from "../../test/harness";

/**
 * The attack tests. A signed-in user of company A tries to reach company B
 * through every route, then the same routes are tried with no login, an expired
 * login, a forged one, and from another website.
 *
 * Every route must be listed below. Adding a route without listing it, or
 * without a login check, fails this file.
 *
 * With ATTACK_URL set, the same requests go to a running site over the network:
 * deploy/inbox.sh staging attack.
 */
type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

interface Target {
  tenantId: string;
  document: SeededDocument;
  approved: SeededDocument;
  userId: string;
  invitationId: string;
}

interface Attack {
  /** "METHOD folder", with the folder relative to app/api. */
  route: string;
  ownerOnly?: boolean;
  /** Path parameters aimed at the target company. */
  params?: (t: Target) => Record<string, string>;
  query?: string;
  json?: (t: Target) => unknown;
  form?: (t: Target) => FormData;
  /** Collection routes cannot return 404: they succeed, but only inside the attacker's own company. */
  expect: 404 | 400 | "own-company-only";
}

const ATTACK_COMPANY = `Attack ${randomUUID()}`;
const byDocument = (t: Target) => ({ documentId: t.document.documentId });

const PROTECTED: Attack[] = [
  { route: "GET documents", query: "&q=SECRET", expect: "own-company-only" },
  {
    route: "POST documents",
    form: (t) => {
      const form = new FormData();
      form.set("tenantId", t.tenantId);
      form.set("allowDuplicate", "yes");
      form.set("file", new File([new Uint8Array(pngBytes())], "attack.png"));
      return form;
    },
    expect: "own-company-only",
  },
  { route: "GET documents/[documentId]", params: byDocument, expect: 404 },
  { route: "DELETE documents/[documentId]", params: byDocument, expect: 404 },
  {
    route: "POST documents/[documentId]/corrections",
    params: byDocument,
    json: (t) => ({ tenantId: t.tenantId, valueId: t.document.totalId, value: "1.00", correctedBy: "forged" }),
    expect: 404,
  },
  { route: "POST documents/[documentId]/approve", params: byDocument, json: () => ({ acknowledgeIssues: true }), expect: 404 },
  { route: "POST documents/[documentId]/reopen", params: (t) => ({ documentId: t.approved.documentId }), expect: 404 },
  { route: "POST documents/[documentId]/retry", params: byDocument, expect: 404 },
  { route: "PATCH account", ownerOnly: true, json: (t) => ({ tenantId: t.tenantId, companyName: "Company A" }), expect: "own-company-only" },
  { route: "POST account/export", ownerOnly: true, json: (t) => ({ tenantId: t.tenantId }), expect: "own-company-only" },
  {
    // The right name and password for company B, sent by the owner of company A.
    route: "POST account/delete",
    ownerOnly: true,
    json: (t) => ({ tenantId: t.tenantId, companyName: "SECRET-B Company", password: PASSWORD }),
    expect: 400,
  },
  { route: "GET documents/[documentId]/file", params: byDocument, expect: 404 },
  { route: "GET pages/[pageId]/image", params: (t) => ({ pageId: t.document.pageId }), expect: 404 },
  {
    route: "POST exports",
    json: (t) => ({ tenantId: t.tenantId, documentIds: [t.approved.documentId], format: "CSV" }),
    expect: 404,
  },
  {
    route: "POST team/invitations",
    ownerOnly: true,
    json: (t) => ({ tenantId: t.tenantId, email: `attack-${randomUUID()}@example.test`, role: "OWNER" }),
    expect: "own-company-only",
  },
  { route: "DELETE team/invitations/[invitationId]", ownerOnly: true, params: (t) => ({ invitationId: t.invitationId }), expect: 404 },
  { route: "DELETE team/members/[userId]", ownerOnly: true, params: (t) => ({ userId: t.userId }), expect: 404 },
  // For the people who run the service. To everyone else these do not exist.
  { route: "POST admin/companies", json: () => ({ name: ATTACK_COMPANY, ownerEmail: `${randomUUID()}@example.test` }), expect: 404 },
  { route: "PATCH admin/companies/[companyId]", params: (t) => ({ companyId: t.tenantId }), json: () => ({ monthlyLimitUsd: 0 }), expect: 404 },
  {
    route: "POST admin/companies/[companyId]/invitation",
    params: (t) => ({ companyId: t.tenantId }),
    json: () => ({ email: `${randomUUID()}@example.test` }),
    expect: 404,
  },
];

/** Work without a login on purpose. Each is covered in accounts.test.ts. */
const PUBLIC = [
  "GET health",
  "POST auth/sign-in",
  "POST auth/sign-out",
  "POST auth/forgot-password",
  "POST auth/reset-password",
  "POST invitations/lookup",
  "POST invitations/accept",
];

const API = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(API, "../..");
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

function filesUnder(folder: string, matches: RegExp): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((f) => matches.test(f) && !f.includes("node_modules"))
    .map((f) => path.join(folder, f));
}

async function loadRoutes(): Promise<Map<string, Handler>> {
  const routes = new Map<string, Handler>();
  for (const file of filesUnder(API, /route\.tsx?$/)) {
    const module = (await import(file)) as Record<string, Handler>;
    for (const method of METHODS.filter((m) => m in module)) {
      const handler = module[method];
      if (handler) routes.set(`${method} ${path.relative(API, path.dirname(file))}`, handler);
    }
  }
  return routes;
}

describe("attacks", () => {
  let routes: Map<string, Handler>;
  let a: Company;
  let b: Company;
  let targetA: Target;
  let targetB: Target;

  async function targetIn(company: Company, marker: string): Promise<Target> {
    const invitation = await authDb().invitation.create({
      data: {
        tenantId: company.tenantId,
        email: `${marker}@example.test`,
        role: "REVIEWER",
        tokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + 1e6),
      },
    });
    return {
      tenantId: company.tenantId,
      document: await seedDocument(company.tenantId, marker),
      approved: await seedDocument(company.tenantId, marker, { status: "APPROVED" }),
      userId: company.reviewer.userId,
      invitationId: invitation.id,
    };
  }

  async function send(
    route: string,
    params: Record<string, string> | undefined,
    options: { query?: string; json?: unknown; form?: FormData; cookie?: string; origin?: string | null },
  ): Promise<Response> {
    const { query = "", ...rest } = options;
    const [method = "", folder = ""] = route.split(" ");
    const handler = routes.get(route);
    if (!handler) throw new Error(`No such route: ${route}`);
    const url = folder.replace(/\[(\w+)\]/g, (_, name: string) => encodeURIComponent(params?.[name] ?? ""));
    const req = request(`/api/${url}${query}`, { method, ...rest });
    if (!RUNNING_SITE) return handler(req, params ? { params: Promise.resolve(params) } : noParams);
    const { pathname, search } = new URL(req.url);
    const headers = new Headers(req.headers);
    headers.delete("content-length");
    return fetch(`${RUNNING_SITE}${pathname}${search}`, {
      method,
      headers,
      body: req.body ? await req.arrayBuffer() : undefined,
      redirect: "manual",
    });
  }

  function call(attack: Attack, target: Target, options: { cookie?: string; origin?: string | null }): Promise<Response> {
    return send(attack.route, attack.params?.(target), {
      // Every attack also claims the target's company outright. It must always be ignored.
      query: `?tenantId=${target.tenantId}${attack.query ?? ""}`,
      json: attack.json?.(target),
      form: attack.form?.(target),
      ...options,
    });
  }

  beforeAll(async () => {
    routes = await loadRoutes();
    [a, b] = await Promise.all([makeCompany("Company A"), makeCompany("SECRET-B Company")]);
    [targetA, targetB] = await Promise.all([targetIn(a, "MARKER-A"), targetIn(b, "SECRET-B")]);
  });

  afterAll(async () => {
    await removeCompany(a.tenantId);
    await removeCompany(b.tenantId);
    await closeAll();
  });

  it("every route is listed here as protected or public", () => {
    expect([...routes.keys()].sort()).toEqual([...PROTECTED.map((p) => p.route), ...PUBLIC].sort());
  });

  it("every page behind the login checks the session itself", () => {
    const pages = filesUnder(path.join(WEB, "app"), /page\.tsx$/).filter((f) => !f.includes("(account)"));
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages) expect(readFileSync(page, "utf8"), page).toMatch(/await requirePageSession\(\)/);
  });

  it("the web app never uses the connection that bypasses tenant isolation", () => {
    const sources = [...filesUnder(path.join(WEB, "app"), /\.tsx?$/), ...filesUnder(path.join(WEB, "lib"), /\.tsx?$/)];
    for (const file of sources.filter((f) => !f.includes(".test."))) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/@dep\/db\/(admin|worker)/);
    }
  });

  it("only admins reach what is about every company", () => {
    const files = filesUnder(path.join(WEB, "app"), /\.tsx?$/).filter((f) => !f.includes(".test."));
    const admin = files.filter((f) => /\/admin\//.test(f));
    expect(admin.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      // Values, not types: a type cannot reach anything.
      if (!admin.includes(file)) expect(text, file).not.toMatch(/^import \{.*lib\/(operator|company)"/m);
      else if (file.endsWith("page.tsx")) expect(text, file).toContain("if (!session.isOperator) notFound();");
      else if (file.endsWith("route.ts")) expect(text, file).toContain("{ operator: true }");
    }
  });

  it.each(PROTECTED)("$route: refuses no login, a forged login and an expired login", async (attack) => {
    const before = await snapshot(b.tenantId);
    expect((await call(attack, targetB, {})).status).toBe(401);

    const [name = "", value = ""] = b.owner.cookie.split("=");
    expect((await call(attack, targetB, { cookie: `${name}=${value.slice(0, -6)}AAAAAA` })).status).toBe(401);

    const expired = await addPerson(b.tenantId, b.name, "OWNER");
    await authDb().session.updateMany({ where: { userId: expired.userId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await call(attack, targetB, { cookie: expired.cookie })).status).toBe(401);
    await authDb().invitation.deleteMany({ where: { email: expired.email } });
    await authDb().user.delete({ where: { id: expired.userId } });
    // Signed in once, but removed from the team since.
    expect((await call(attack, targetB, { cookie: expired.cookie })).status).toBe(401);

    expect(await snapshot(b.tenantId)).toBe(before);
  });

  it.each(PROTECTED)("$route: company A cannot reach company B", async (attack) => {
    const before = await snapshot(b.tenantId);
    for (const attacker of attack.ownerOnly ? [a.owner] : [a.owner, a.reviewer]) {
      const res = await call(attack, targetB, { cookie: attacker.cookie });
      const body = await res.text();
      if (attack.expect !== "own-company-only") expect(res.status, body).toBe(attack.expect);
      else expect(res.status, body).toBeLessThan(300);
      expect(body).not.toContain("SECRET-B");
      expect(body).not.toContain(b.tenantId);
      expect(body).not.toContain(a.tenantId);
    }
    expect(await snapshot(b.tenantId)).toBe(before);
  });

  it("none of these attacks added a company", async () => {
    expect(await adminPrisma.tenant.count({ where: { name: ATTACK_COMPANY } })).toBe(0);
  });

  it.each(PROTECTED.filter((p) => !p.route.startsWith("GET")))("$route: refuses other websites", async (attack) => {
    const before = await snapshot(a.tenantId);
    for (const origin of ["https://evil.example", "null", "http://localhost:3000.evil.example", null]) {
      expect((await call(attack, targetA, { cookie: a.owner.cookie, origin })).status).toBe(403);
    }
    expect(await snapshot(a.tenantId)).toBe(before);
  });

  it.each(PROTECTED.filter((p) => p.ownerOnly))("$route: refuses a reviewer", async (attack) => {
    const before = await snapshot(a.tenantId);
    expect((await call(attack, targetA, { cookie: a.reviewer.cookie })).status).toBe(403);
    expect(await snapshot(a.tenantId)).toBe(before);
  });

  it("cannot mix another company's invoice into an export or a correction", async () => {
    const res = await send("POST exports", undefined, {
      cookie: a.owner.cookie,
      json: { documentIds: [targetA.approved.documentId, targetB.approved.documentId], format: "JSON" },
    });
    expect(res.status).toBe(404);

    const params = { documentId: targetA.document.documentId };
    const before = await snapshot(b.tenantId);
    for (const valueId of [targetB.document.totalId, targetB.document.lineValueId]) {
      const answer = await send("POST documents/[documentId]/corrections", params, {
        cookie: a.owner.cookie,
        json: { valueId, value: "1" },
      });
      expect(answer.status).toBe(404);
    }
    expect(await snapshot(b.tenantId)).toBe(before);
  });

  it("odd ids are refused without an error", async () => {
    for (const pageId of ["../../etc/passwd", "%00", "a".repeat(500), "' OR 1=1 --", "a"]) {
      const res = await send("GET pages/[pageId]/image", { pageId }, { cookie: a.owner.cookie });
      expect(res.status, pageId).toBe(404);
    }
  });

  it("a full normal run works, and records the signed-in user whatever the browser claims", async () => {
    const mine = await seedDocument(a.tenantId, "MINE");
    const target: Target = { ...targetA, document: mine, approved: mine };
    const find = (route: string) => {
      const attack = PROTECTED.find((p) => p.route === route);
      if (!attack) throw new Error(route);
      return attack;
    };
    const { cookie, email } = a.reviewer;

    const image = await call(find("GET pages/[pageId]/image"), target, { cookie });
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("cache-control")).toContain("no-store");
    const original = await call(find("GET documents/[documentId]/file"), target, { cookie });
    expect(original.headers.get("content-disposition")).toMatch(/^attachment; filename="MINE\.png"/);
    expect(original.headers.get("content-security-policy")).toContain("sandbox");

    expect((await call(find("POST documents/[documentId]/corrections"), target, { cookie })).status).toBe(200);
    const correction = await adminPrisma.correction.findFirstOrThrow({ where: { extractionFieldId: mine.totalId } });
    expect(correction).toMatchObject({ correctedBy: email, originalValue: "110.00", correctedValue: "1.00" });

    expect((await call(find("POST exports"), target, { cookie })).status).toBe(409);
    expect((await call(find("POST documents/[documentId]/approve"), target, { cookie })).status).toBe(200);
    const csv = await call(find("POST exports"), target, { cookie });
    expect(await csv.text()).toContain("MINE Ltd");
    expect(await adminPrisma.export.findFirst({ where: { extraction: { documentId: mine.documentId } } })).toMatchObject({
      exportedBy: email,
    });

    expect((await filesOf(a.tenantId)).filter((f) => f.includes(mine.documentId))).toHaveLength(2);
    expect((await call(find("DELETE documents/[documentId]"), target, { cookie })).status).toBe(200);
    expect((await filesOf(a.tenantId)).filter((f) => f.includes(mine.documentId))).toEqual([]);
    expect((await snapshot(a.tenantId)).match(new RegExp(mine.documentId, "g"))?.length).toBe(3); // audit trail only
    expect(await snapshot(a.tenantId)).not.toContain("MINE");
  });

  it("the audit trail cannot be rewritten by the app", async () => {
    await expect(withTenant(a.tenantId, (tx) => tx.auditEvent.updateMany({ data: { actor: "nobody" } }))).rejects.toThrow(
      /permission denied/,
    );
  });
});
