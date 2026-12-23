import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { authDb } from "@dep/db";
import { adminPrisma } from "@dep/db/admin";
import { currentMonth } from "../../lib/ai-budget";
import { companyDashboard } from "../../lib/dashboard";
import { adminOverview, monitorReport } from "../../lib/operator";
import { acceptInvitation } from "../../lib/team";
import {
  closeAll,
  makeCompany,
  makeOperator,
  noParams,
  PASSWORD,
  removeCompany,
  request,
  seedDocument,
  type Company,
} from "../../test/harness";
import { POST as inviteOwnerRoute } from "./admin/companies/[companyId]/invitation/route";
import { PATCH as limitRoute } from "./admin/companies/[companyId]/route";
import { POST as addCompanyRoute } from "./admin/companies/route";
import { POST as correctRoute } from "./documents/[documentId]/corrections/route";
import { POST as approveRoute } from "./documents/[documentId]/approve/route";

describe("dashboards", () => {
  let customer: Company;
  let staff: Company;
  const added: string[] = [];
  beforeAll(async () => {
    [customer, staff] = await Promise.all([makeCompany("Customer"), makeCompany("Staff")]);
    await makeOperator(staff.owner);
  });
  afterAll(async () => {
    for (const id of [customer.tenantId, staff.tenantId, ...added]) await removeCompany(id);
    await closeAll();
  });

  const send = (json: unknown, cookie = staff.owner.cookie, method = "POST") => request("/api/admin/x", { method, cookie, json });
  const at = (companyId: string) => ({ params: Promise.resolve({ companyId }) });
  const rowOf = async (id: string) => (await adminOverview()).companies.find((c) => c.id === id);

  describe("the company's own", () => {
    it("counts what is waiting, what was approved and what had to be corrected", async () => {
      const [unchanged, corrected, waiting] = [
        await seedDocument(customer.tenantId, "UNCHANGED"),
        await seedDocument(customer.tenantId, "CORRECTED"),
        await seedDocument(customer.tenantId, "WAITING"),
      ];
      await seedDocument(staff.tenantId, "OTHER-COMPANY");
      await adminPrisma.document.update({ where: { id: waiting.documentId }, data: { uploadedAt: new Date("2020-01-15T00:00:00Z") } });
      const post = (json: unknown) => request("/api/x", { method: "POST", cookie: customer.reviewer.cookie, json });
      const on = (d: { documentId: string }) => ({ params: Promise.resolve({ documentId: d.documentId }) });
      expect((await correctRoute(post({ valueId: corrected.vendorId, value: "Right Ltd" }), on(corrected))).status).toBe(200);
      for (const d of [unchanged, corrected]) {
        expect((await approveRoute(post({ acknowledgeIssues: true }), on(d))).status).toBe(200);
      }

      const dashboard = await companyDashboard(customer.tenantId);
      expect(dashboard.waiting).toEqual({ review: 1, paused: 0, failed: 0, notExported: 2 });
      expect(dashboard.months).toHaveLength(6);
      expect(dashboard.months.at(-1)).toEqual({ month: currentMonth(), added: 2, approved: 2, approvedUnchanged: 1 });
      expect(dashboard.months[0]).toMatchObject({ added: 0, approved: 0 });
      expect(dashboard.activity[0]).toMatchObject({ actor: customer.reviewer.email, text: "approved", document: { id: corrected.documentId } });
      expect(JSON.stringify(dashboard)).not.toContain("OTHER-COMPANY");
    });
  });

  describe("the admin's", () => {
    it("shows usage and cost per company, and nothing that is on an invoice", async () => {
      await adminPrisma.aiSpending.create({ data: { tenantId: customer.tenantId, month: currentMonth(), costUsd: 1.25, documents: 5 } });
      const overview = await adminOverview();
      expect(overview.companies.find((c) => c.id === customer.tenantId)).toMatchObject({
        name: "Customer",
        people: 2,
        owners: [customer.owner.email],
        invoices: 3,
        added: 2,
        inReview: 1,
        approved: 2,
        approvedUnchanged: 1,
        aiCostUsd: 1.25,
        aiDocuments: 5,
        ownLimitUsd: null,
      });
      expect(overview.aiCostUsd).toBeGreaterThanOrEqual(1.25);
      for (const text of ["UNCHANGED", "CORRECTED", "WAITING", "Right Ltd", "110.00"]) expect(JSON.stringify(overview)).not.toContain(text);
    });

    it("adds a company whose owner can sign in, and refuses an address that is taken", async () => {
      const email = `new-${randomUUID()}@example.test`;
      const res = await addCompanyRoute(send({ name: " New\u0000 Company ", ownerEmail: email }), noParams);
      expect(res.status).toBe(201);
      const { companyId, url } = (await res.json()) as { companyId: string; url: string };
      added.push(companyId);
      expect(await rowOf(companyId)).toMatchObject({ name: "New Company", people: 0, invited: email });
      await acceptInvitation({ token: url.split("#")[1] ?? "", name: "New", password: PASSWORD });
      expect(await rowOf(companyId)).toMatchObject({ people: 1, owners: [email], invited: null });
      expect(await adminPrisma.schema.count({ where: { tenantId: companyId } })).toBe(1);

      expect((await addCompanyRoute(send({ name: "Second", ownerEmail: email.toUpperCase() }), noParams)).status).toBe(409);
      expect((await addCompanyRoute(send({ name: " ", ownerEmail: email }), noParams)).status).toBe(400);
      expect(await adminPrisma.tenant.count({ where: { name: "Second" } })).toBe(0);
    });

    it("can replace a lost invitation, but never let itself into a company that is in use", async () => {
      const mail = () => `owner-${randomUUID()}@example.test`;
      const created = (await (await addCompanyRoute(send({ name: "Waiting", ownerEmail: mail() }), noParams)).json()) as {
        companyId: string;
        url: string;
      };
      added.push(created.companyId);
      const again = await inviteOwnerRoute(send({ email: mail() }), at(created.companyId));
      expect(again.status).toBe(201);
      const { url } = (await again.json()) as { url: string };
      const accept = (link: string) => acceptInvitation({ token: link.split("#")[1] ?? "", name: "O", password: PASSWORD });
      await expect(accept(created.url)).rejects.toThrow(/not valid any more/); // only the newest link works
      await accept(url);

      for (const id of [created.companyId, customer.tenantId]) {
        const before = await authDb().invitation.count({ where: { tenantId: id } });
        expect((await inviteOwnerRoute(send({ email: mail() }), at(id))).status).toBe(409);
        expect(await authDb().invitation.count({ where: { tenantId: id } })).toBe(before);
      }
      expect((await inviteOwnerRoute(send({ email: mail() }), at(randomUUID()))).status).toBe(404);
    });

    it("changes a company's AI limit, puts it back to the normal one, and records who did", async () => {
      const set = async (monthlyLimitUsd: unknown, id = customer.tenantId) =>
        (await limitRoute(send({ monthlyLimitUsd }, undefined, "PATCH"), at(id))).status;
      expect(await set(12.5)).toBe(200);
      expect((await rowOf(customer.tenantId))?.ownLimitUsd).toBe(12.5);
      expect(await set(0)).toBe(200);
      expect((await rowOf(customer.tenantId))?.ownLimitUsd).toBe(0);
      expect(await set(null)).toBe(200);
      expect((await rowOf(customer.tenantId))?.ownLimitUsd).toBeNull();
      for (const wrong of [-1, "5", 1e9, undefined]) expect(await set(wrong)).toBe(400);
      expect(await set(5, randomUUID())).toBe(404);
      const events = await adminPrisma.auditEvent.findMany({ where: { tenantId: customer.tenantId, action: "company.limit-changed" } });
      expect(events).toHaveLength(3);
      expect(events[0]?.actor).toBe(staff.owner.email);
    });

    it("stops working the moment someone is no longer an admin", async () => {
      await adminPrisma.operator.delete({ where: { userId: staff.owner.userId } });
      expect((await limitRoute(send({ monthlyLimitUsd: 1 }, undefined, "PATCH"), at(customer.tenantId))).status).toBe(404);
      await makeOperator(staff.owner);
      expect((await limitRoute(send({ monthlyLimitUsd: null }, undefined, "PATCH"), at(customer.tenantId))).status).toBe(200);
    });

    it("passes on what the monitor found, and says so when the monitor is silent", async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), "status-"));
      vi.stubEnv("STATUS_DIR", dir);
      const now = Date.parse("2026-12-23T12:00:00Z");
      const report = (minutesAgo: number, problems: unknown[]) =>
        writeFile(path.join(dir, "problems.json"), JSON.stringify({ at: new Date(now - minutesAgo * 60_000), problems }));
      expect(await monitorReport(now)).toEqual({ state: "missing" });
      await report(4, []);
      expect(await monitorReport(now)).toEqual({ state: "ok", minutesAgo: 4 });
      await report(1, [{ key: "disk", text: "The disk is almost full: 4% free." }]);
      expect(await monitorReport(now)).toEqual({ state: "problems", minutesAgo: 1, problems: ["The disk is almost full: 4% free."] });
      await report(40, []);
      expect(await monitorReport(now)).toEqual({ state: "silent", minutesAgo: 40 });
      await writeFile(path.join(dir, "problems.json"), "{half a fi");
      expect(await monitorReport(now)).toEqual({ state: "missing" });
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true });
    });
  });
});
