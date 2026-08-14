import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminPrisma } from "@dep/db";
import { exportExtraction } from "./index.js";

/**
 * Exercises real CSV/JSON export against the database: an extraction with
 * one header field and two line items exports to both formats, and
 * re-exporting an unchanged extraction produces a byte-identical checksum
 * (the Phase 6 re-export gate — CLAUDE.md's "reprocessing must replace, not
 * duplicate" applies equally to re-exporting unchanged state).
 */
describe("export", () => {
  let tenantId: string;
  let extractionId: string;

  beforeAll(async () => {
    const documentType = await adminPrisma.documentType.upsert({
      where: { key: "invoice" },
      update: {},
      create: { key: "invoice", label: "Invoice" },
    });

    const tenant = await adminPrisma.tenant.create({ data: { name: "Export Flow Test Tenant" } });
    tenantId = tenant.id;

    const schema = await adminPrisma.schema.create({
      data: { tenantId, documentTypeId: documentType.id, name: "Export Flow Test Schema" },
    });
    const schemaVersion = await adminPrisma.schemaVersion.create({
      data: { tenantId, schemaId: schema.id, version: 1, isActive: true },
    });

    const totalField = await adminPrisma.field.create({
      data: {
        tenantId,
        schemaVersionId: schemaVersion.id,
        key: "total_amount",
        label: "Total",
        type: "CURRENCY",
        groupKey: "monetary_summary",
        neverWrong: true,
      },
    });
    const descriptionField = await adminPrisma.field.create({
      data: {
        tenantId,
        schemaVersionId: schemaVersion.id,
        key: "description",
        label: "Description",
        type: "STRING",
        groupKey: "line_items",
        isLineItem: true,
      },
    });
    const amountField = await adminPrisma.field.create({
      data: {
        tenantId,
        schemaVersionId: schemaVersion.id,
        key: "amount",
        label: "Amount",
        type: "CURRENCY",
        groupKey: "line_items",
        isLineItem: true,
      },
    });

    const document = await adminPrisma.document.create({
      data: {
        tenantId,
        documentTypeId: documentType.id,
        originalFilename: "export-flow-test.pdf",
        storageUri: "test/export-flow-test.pdf",
        status: "APPROVED",
      },
    });

    const extraction = await adminPrisma.extraction.create({
      data: { tenantId, documentId: document.id, schemaVersionId: schemaVersion.id, status: "APPROVED" },
    });
    extractionId = extraction.id;

    await adminPrisma.extractionField.create({
      data: { tenantId, extractionId, fieldId: totalField.id, value: "150.00", normalizedValue: "150.00", grounded: true },
    });

    const row0 = await adminPrisma.extractionLineItem.create({
      data: { tenantId, extractionId, rowIndex: 0 },
    });
    await adminPrisma.extractionLineItemValue.create({
      data: { tenantId, lineItemId: row0.id, fieldId: descriptionField.id, value: "Widget" },
    });
    await adminPrisma.extractionLineItemValue.create({
      data: { tenantId, lineItemId: row0.id, fieldId: amountField.id, value: "100.00" },
    });

    const row1 = await adminPrisma.extractionLineItem.create({
      data: { tenantId, extractionId, rowIndex: 1 },
    });
    await adminPrisma.extractionLineItemValue.create({
      data: { tenantId, lineItemId: row1.id, fieldId: descriptionField.id, value: "Gadget, deluxe" },
    });
    await adminPrisma.extractionLineItemValue.create({
      data: { tenantId, lineItemId: row1.id, fieldId: amountField.id, value: "50.00" },
    });
  });

  afterAll(async () => {
    await adminPrisma.export.deleteMany({ where: { tenantId } });
    await adminPrisma.extractionLineItemValue.deleteMany({ where: { tenantId } });
    await adminPrisma.extractionLineItem.deleteMany({ where: { tenantId } });
    await adminPrisma.extractionField.deleteMany({ where: { tenantId } });
    await adminPrisma.extraction.deleteMany({ where: { tenantId } });
    await adminPrisma.document.deleteMany({ where: { tenantId } });
    await adminPrisma.field.deleteMany({ where: { tenantId } });
    await adminPrisma.schemaVersion.deleteMany({ where: { tenantId } });
    await adminPrisma.schema.deleteMany({ where: { tenantId } });
    await adminPrisma.tenant.delete({ where: { id: tenantId } });
    await adminPrisma.$disconnect();
  });

  it("exports JSON with deterministic field/line-item ordering", async () => {
    const result = await exportExtraction(extractionId, tenantId, "JSON");
    expect(result.format).toBe("JSON");

    const content = JSON.parse(await readFile(result.payloadUri, "utf8"));
    expect(content.fields.map((f: { key: string }) => f.key)).toEqual(["total_amount"]);
    expect(content.lineItems).toHaveLength(2);
    expect(content.lineItems[0].values.map((v: { key: string }) => v.key)).toEqual(["amount", "description"]);
    expect(content.lineItems[0].values.find((v: { key: string }) => v.key === "description").value).toBe("Widget");

    const exportRow = await adminPrisma.export.findFirst({ where: { extractionId, format: "JSON" } });
    expect(exportRow?.checksum).toBe(result.checksum);
  });

  it("exports CSV with header fields repeated per line-item row and correct quoting", async () => {
    const result = await exportExtraction(extractionId, tenantId, "CSV");
    const content = await readFile(result.payloadUri, "utf8");
    const lines = content.trim().split("\n");

    expect(lines[0]).toBe("total_amount,line_item_amount,line_item_description,line_item_row_index");
    expect(lines[1]).toBe("150.00,100.00,Widget,0");
    expect(lines[2]).toBe('150.00,50.00,"Gadget, deluxe",1');
  });

  it("re-exporting an unchanged extraction is byte-identical (re-export gate)", async () => {
    const first = await exportExtraction(extractionId, tenantId, "JSON");
    const second = await exportExtraction(extractionId, tenantId, "JSON");
    expect(second.checksum).toBe(first.checksum);

    const exportRows = await adminPrisma.export.findMany({ where: { extractionId, format: "JSON" } });
    expect(exportRows.length).toBeGreaterThanOrEqual(2);
    expect(new Set(exportRows.map((r) => r.checksum)).size).toBe(1);
  });
});
