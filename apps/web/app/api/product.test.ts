import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authDb } from "@dep/db";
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
  seedDocument,
  signIn,
  snapshot,
  type Company,
} from "../../test/harness";
import { PATCH as renameRoute } from "./account/route";
import { POST as deleteAccountRoute } from "./account/delete/route";
import { POST as exportAccountRoute } from "./account/export/route";
import { POST as approveRoute } from "./documents/[documentId]/approve/route";
import { POST as retryRoute } from "./documents/[documentId]/retry/route";
import { GET as detailRoute } from "./documents/[documentId]/route";
import { GET as listRoute, POST as uploadRoute } from "./documents/route";
import { POST as exportRoute } from "./exports/route";

const on = (documentId: string) => ({ params: Promise.resolve({ documentId }) });

describe("product", () => {
  let a: Company;
  let b: Company;
  beforeAll(async () => {
    [a, b] = await Promise.all([makeCompany("Product A"), makeCompany("Product B")]);
  });
  afterAll(async () => {
    await removeCompany(a.tenantId);
    await removeCompany(b.tenantId);
    await closeAll();
  });

  const post = (company: Company, json?: unknown, method = "POST") => request("/api/x", { method, cookie: company.owner.cookie, json });
  async function upload(company: Company, bytes: Buffer, allowDuplicate = false) {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], "scan.png"));
    if (allowDuplicate) form.set("allowDuplicate", "yes");
    const res = await uploadRoute(request("/api/documents", { method: "POST", cookie: company.owner.cookie, form }), noParams);
    return { status: res.status, body: (await res.json()) as { documentId?: string; duplicateOf?: { id: string; fileName: string } } };
  }

  describe("duplicates", () => {
    it("warns about an identical file, lets the person add it anyway, and records who did", async () => {
      const bytes = pngBytes(51, 33);
      const first = await upload(a, bytes);
      expect(first.status).toBe(201);
      const second = await upload(a, bytes);
      expect(second).toMatchObject({ status: 409, body: { duplicateOf: { id: first.body.documentId, fileName: "scan.png" } } });
      const third = await upload(a, bytes, true);
      expect(third.status).toBe(201);
      expect(
        await adminPrisma.auditEvent.findFirst({ where: { documentId: third.body.documentId, action: "document.uploaded" } }),
      ).toMatchObject({ actor: a.owner.email, detail: { duplicateAllowed: first.body.documentId } });
      // Another company with the same file learns nothing.
      expect((await upload(b, bytes)).status).toBe(201);
    });

    it("does not warn about a copy that could not be read", async () => {
      const bytes = pngBytes(52, 33);
      const { body } = await upload(a, bytes);
      await adminPrisma.document.update({ where: { id: body.documentId }, data: { status: "FAILED" } });
      expect((await upload(a, bytes)).status).toBe(201);
    });

    it("asks before approving the same vendor and invoice number twice", async () => {
      const values = { vendor_name: "Acme Ltd", invoice_number: "INV-7", subtotal: "100.00", tax_amount: "10.00", total_amount: "110.00" };
      const first = await seedDocument(a.tenantId, "first", { status: "APPROVED", values });
      const again = await seedDocument(a.tenantId, "again", { values: { ...values, vendor_name: " ACME LTD", invoice_number: "inv-7 " } });
      const different = await seedDocument(a.tenantId, "different", { values: { ...values, invoice_number: "INV-8" } });
      await seedDocument(b.tenantId, "other company", { values });

      const detail = async (id: string) =>
        (await (await detailRoute(post(a, undefined, "GET"), on(id))).json()) as { duplicates: Array<{ id: string; reason: string }> };
      expect((await detail(again.documentId)).duplicates).toEqual([{ id: first.documentId, fileName: "first.png", reason: "SAME_NUMBER" }]);
      expect((await detail(different.documentId)).duplicates).toEqual([]);

      expect((await approveRoute(post(a, {}), on(again.documentId))).status).toBe(409);
      expect((await approveRoute(post(a, { acknowledgeIssues: true }), on(again.documentId))).status).toBe(200);
      expect(await adminPrisma.auditEvent.findFirst({ where: { documentId: again.documentId, action: "document.approved" } })).toMatchObject({
        actor: a.owner.email,
        detail: { duplicatesAllowed: [first.documentId] },
      });
    });

    it("does not treat two invoices without a number as the same", async () => {
      const values = { vendor_name: "Nameless", invoice_number: null, total_amount: "5.00" };
      await seedDocument(a.tenantId, "n1", { values });
      const second = await seedDocument(a.tenantId, "n2", { values });
      const res = await detailRoute(post(a, undefined, "GET"), on(second.documentId));
      expect(await res.json()).toMatchObject({ duplicates: [] });
    });
  });

  it("puts a failed file back in line, but nothing else", async () => {
    const { body } = await upload(a, pngBytes(53, 33));
    const id = body.documentId ?? "";
    expect((await retryRoute(post(a), on(id))).status).toBe(409);
    await adminPrisma.document.update({ where: { id }, data: { status: "FAILED", failureReason: "No.", attempts: 3 } });
    expect((await retryRoute(post(a), on(id))).status).toBe(200);
    expect(await adminPrisma.document.findUnique({ where: { id } })).toMatchObject({ status: "UPLOADED", failureReason: null, attempts: 0 });
  });

  it("exports several invoices as one file, with a record for each", async () => {
    const docs = await Promise.all(
      ["m1", "m2", "m3"].map((name) => seedDocument(a.tenantId, name, { status: "APPROVED" })),
    );
    const documentIds = docs.map((d) => d.documentId);
    const res = await exportRoute(post(a, { documentIds, format: "CSV" }), noParams);
    const csv = await res.text();
    for (const name of ["m1", "m2", "m3"]) expect(csv).toContain(`${name} Ltd`);
    expect(await adminPrisma.auditEvent.count({ where: { action: "document.exported", documentId: { in: documentIds }, actor: a.owner.email } })).toBe(3);
  });

  it("renames the company, and cleans the name", async () => {
    expect((await renameRoute(post(a, { companyName: "  New\u0000 Name\n" }, "PATCH"), noParams)).status).toBe(200);
    expect((await authDb().tenant.findUnique({ where: { id: a.tenantId } }))?.name).toBe("New Name");
    expect((await renameRoute(post(a, { companyName: " \n " }, "PATCH"), noParams)).status).toBe(400);
  });

  describe("the whole account", () => {
    it("downloads as a ZIP that ordinary tools can open", async () => {
      const doc = await seedDocument(a.tenantId, "Übung");
      const res = await exportAccountRoute(post(a), noParams);
      expect(res.headers.get("content-disposition")).toMatch(/\.zip"/);
      const dir = mkdtempSync(path.join(os.tmpdir(), "zip-"));
      writeFileSync(path.join(dir, "all.zip"), Buffer.from(await res.arrayBuffer()));
      execFileSync("unzip", ["-q", "all.zip", "-d", "out"], { cwd: dir }); // fails on a bad checksum
      const read = (name: string) => readFileSync(path.join(dir, "out", name));
      expect(JSON.parse(read(`invoices/${doc.documentId}/invoice.json`).toString())).toMatchObject({ fileName: "Übung.png" });
      expect(read(`invoices/${doc.documentId}/original.png`).equals(pngBytes())).toBe(true);
      expect(JSON.parse(read("team.json").toString())).toHaveLength(2);
      const listed = execFileSync("unzip", ["-Z1", "all.zip"], { cwd: dir }).toString();
      const count = await adminPrisma.document.count({ where: { tenantId: a.tenantId } });
      expect(listed.match(/invoice\.json/g)).toHaveLength(count);
    });

    it("is deleted completely, only with the right name and password, and touches nobody else", async () => {
      const gone = await makeCompany("Going Away");
      await seedDocument(gone.tenantId, "x");
      for (let i = 0; i < 22; i++) await seedDocument(gone.tenantId, `n${i}`, { status: "APPROVED" });
      await adminPrisma.aiSpending.create({ data: { tenantId: gone.tenantId, month: "2020-01", costUsd: 1 } });
      const remove = (json: unknown) => deleteAccountRoute(post(gone, json), noParams);
      const beforeB = await snapshot(b.tenantId);
      const before = await snapshot(gone.tenantId);
      expect((await remove({ companyName: "Going Away", password: "wrong password here" })).status).toBe(400);
      expect((await remove({ companyName: "Someone Else", password: PASSWORD })).status).toBe(400);
      expect(await snapshot(gone.tenantId)).toBe(before);

      expect((await remove({ companyName: "Going Away", password: PASSWORD })).status).toBe(200);
      expect(await filesOf(gone.tenantId)).toEqual([]);
      const left = (await snapshot(gone.tenantId)).split("\n").filter((line) => line.includes(gone.tenantId));
      expect(left).toEqual([expect.stringMatching(/^ai_spending:/)]); // the cost, and nothing about the company
      expect(await authDb().user.count({ where: { email: { in: [gone.owner.email, gone.reviewer.email] } } })).toBe(0);
      expect((await listRoute(request("/api/documents", { cookie: gone.reviewer.cookie }), noParams)).status).toBe(401);
      expect((await signIn(gone.owner.email)).status).toBe(401);
      expect(await snapshot(b.tenantId)).toBe(beforeB);
      await adminPrisma.aiSpending.deleteMany({ where: { tenantId: gone.tenantId } });
    });

    it("works for an owner who joined later too", async () => {
      const small = await makeCompany("Small");
      const second = await addPerson(small.tenantId, "Small", "OWNER");
      const res = await deleteAccountRoute(
        request("/api/x", { method: "POST", cookie: second.cookie, json: { companyName: "Small", password: PASSWORD } }),
        noParams,
      );
      expect(res.status).toBe(200);
      expect(await adminPrisma.tenant.count({ where: { id: small.tenantId } })).toBe(0);
    });
  });
});
