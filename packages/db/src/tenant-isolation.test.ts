import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminPrisma } from "./admin.js";
import { withTenant } from "./client.js";

/**
 * Proves row-level security actually isolates tenants when queried through
 * the restricted `dep_app` role (via withTenant) — not just that a
 * tenant_id column exists. Gate 2 requirement: "a test proving tenant A
 * cannot read tenant B."
 */
describe("tenant isolation (row-level security)", () => {
  let documentTypeId: string;
  let tenantAId: string;
  let tenantBId: string;
  let tenantADocId: string;
  let tenantBDocId: string;

  beforeAll(async () => {
    const documentType = await adminPrisma.documentType.upsert({
      where: { key: "invoice" },
      update: {},
      create: { key: "invoice", label: "Invoice" },
    });
    documentTypeId = documentType.id;

    const tenantA = await adminPrisma.tenant.create({
      data: { name: "RLS Test Tenant A" },
    });
    const tenantB = await adminPrisma.tenant.create({
      data: { name: "RLS Test Tenant B" },
    });
    tenantAId = tenantA.id;
    tenantBId = tenantB.id;

    const docA = await adminPrisma.document.create({
      data: {
        tenantId: tenantAId,
        documentTypeId,
        originalFilename: "tenant-a-doc.pdf",
        storageUri: "test/tenant-a-doc.pdf",
        status: "UPLOADED",
      },
    });
    const docB = await adminPrisma.document.create({
      data: {
        tenantId: tenantBId,
        documentTypeId,
        originalFilename: "tenant-b-doc.pdf",
        storageUri: "test/tenant-b-doc.pdf",
        status: "UPLOADED",
      },
    });
    tenantADocId = docA.id;
    tenantBDocId = docB.id;
  });

  afterAll(async () => {
    // Cleanup runs as the admin role, which bypasses RLS by design.
    await adminPrisma.document.deleteMany({
      where: { id: { in: [tenantADocId, tenantBDocId] } },
    });
    await adminPrisma.tenant.deleteMany({
      where: { id: { in: [tenantAId, tenantBId] } },
    });
    await adminPrisma.$disconnect();
  });

  it("scopes findMany to the session tenant only", async () => {
    const asTenantA = await withTenant(tenantAId, (tx) =>
      tx.document.findMany({ where: { id: { in: [tenantADocId, tenantBDocId] } } }),
    );

    expect(asTenantA.map((d) => d.id)).toEqual([tenantADocId]);
    expect(asTenantA.map((d) => d.id)).not.toContain(tenantBDocId);
  });

  it("cannot read a specific row belonging to another tenant by id", async () => {
    const crossTenantRead = await withTenant(tenantAId, (tx) =>
      tx.document.findUnique({ where: { id: tenantBDocId } }),
    );

    expect(crossTenantRead).toBeNull();
  });

  it("each tenant sees only its own row when scoped to itself", async () => {
    const ownRead = await withTenant(tenantBId, (tx) =>
      tx.document.findUnique({ where: { id: tenantBDocId } }),
    );

    expect(ownRead?.id).toBe(tenantBDocId);
  });
});
