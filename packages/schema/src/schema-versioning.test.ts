import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminPrisma } from "@dep/db/admin";
import { createSchema, createSchemaVersion, getActiveSchemaVersion, resolveSchemaVersion } from "./index.js";

/**
 * Gate 2 requirement: "a schema can be edited, and existing extractions
 * still resolve against the version they were created with." This proves
 * it end to end — create v1, attach an extraction to it, edit the schema
 * (creating v2), and confirm the extraction's original version is
 * untouched while new lookups pick up v2.
 */
describe("schema versioning", () => {
  let tenantId: string;
  let documentTypeId: string;
  let documentId: string;

  beforeAll(async () => {
    const documentType = await adminPrisma.documentType.upsert({
      where: { key: "invoice" },
      update: {},
      create: { key: "invoice", label: "Invoice" },
    });
    documentTypeId = documentType.id;

    const tenant = await adminPrisma.tenant.create({
      data: { name: "Schema Versioning Test Tenant" },
    });
    tenantId = tenant.id;

    const document = await adminPrisma.document.create({
      data: {
        tenantId,
        documentTypeId,
        originalFilename: "versioning-test.pdf",
        storageUri: "test/versioning-test.pdf",
        status: "UPLOADED",
      },
    });
    documentId = document.id;
  });

  afterAll(async () => {
    await adminPrisma.extraction.deleteMany({ where: { document: { tenantId } } });
    await adminPrisma.field.deleteMany({ where: { tenantId } });
    await adminPrisma.schemaVersion.deleteMany({ where: { tenantId } });
    await adminPrisma.schema.deleteMany({ where: { tenantId } });
    await adminPrisma.document.deleteMany({ where: { tenantId } });
    await adminPrisma.tenant.delete({ where: { id: tenantId } });
    await adminPrisma.$disconnect();
  });

  it("an extraction keeps resolving its original field set after the schema is edited", async () => {
    const v1 = await createSchema({
      tenantId,
      documentTypeId,
      name: "Versioning Test Schema",
      fields: [
        {
          key: "total_amount",
          label: "Total amount",
          type: "CURRENCY",
          required: true,
          groupKey: "monetary_summary",
          neverWrong: true,
        },
      ],
    });

    expect(v1.version).toBe(1);
    expect(v1.isActive).toBe(true);

    const extraction = await adminPrisma.extraction.create({
      data: {
        tenantId,
        documentId,
        schemaVersionId: v1.id,
        status: "PENDING",
      },
    });

    // Edit the schema: v2 renames the field and adds a new one.
    const v2 = await createSchemaVersion({
      tenantId,
      schemaId: v1.schemaId,
      fields: [
        {
          key: "grand_total",
          label: "Grand total",
          type: "CURRENCY",
          required: true,
          groupKey: "monetary_summary",
          neverWrong: true,
        },
        {
          key: "invoice_number",
          label: "Invoice number",
          type: "STRING",
          required: true,
          groupKey: "identity_and_dates",
        },
      ],
    });

    expect(v2.version).toBe(2);
    expect(v2.isActive).toBe(true);

    // The extraction still points at v1's id — resolving it must return
    // v1's original field set, unaffected by the edit.
    const resolvedForExtraction = await resolveSchemaVersion({
      tenantId,
      schemaVersionId: extraction.schemaVersionId,
    });

    expect(resolvedForExtraction?.id).toBe(v1.id);
    expect(resolvedForExtraction?.version).toBe(1);
    expect(resolvedForExtraction?.fields.map((f) => f.key)).toEqual(["total_amount"]);

    // v1 is no longer active; the schema-level lookup now returns v2.
    const active = await getActiveSchemaVersion({ tenantId, documentTypeId });
    expect(active?.id).toBe(v2.id);
    expect(active?.fields.map((f) => f.key).sort()).toEqual(["grand_total", "invoice_number"]);

    // Resolving v1 directly still works and is still inactive-but-intact.
    const v1Again = await resolveSchemaVersion({ tenantId, schemaVersionId: v1.id });
    expect(v1Again?.isActive).toBe(false);
    expect(v1Again?.fields.map((f) => f.key)).toEqual(["total_amount"]);
  });
});
