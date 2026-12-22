import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminPrisma } from "@dep/db/admin";
import { csvCell, exportDocuments } from "./index.js";

/**
 * Exercises real CSV/JSON export against the database: an extraction with
 * one header field and two line items exports to both formats, and
 * re-exporting an unchanged extraction produces a byte-identical checksum
 * (the Phase 6 re-export gate — CLAUDE.md's "reprocessing must replace, not
 * duplicate" applies equally to re-exporting unchanged state).
 */
describe("export", () => {
  let tenantId: string;
  let documentId: string;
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

    documentId = document.id;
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
    await adminPrisma.auditEvent.deleteMany({ where: { tenantId } });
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

  async function exportAs(format: "CSV" | "JSON"): Promise<{ text: string; checksum: string }> {
    const outcome = await exportDocuments({ tenantId, documentIds: [documentId], format, exportedBy: "owner@example.com" });
    if (!outcome.ok) throw new Error(outcome.kind);
    return { text: outcome.content.toString("utf8"), checksum: outcome.checksum };
  }

  it("exports JSON with deterministic field/line-item ordering, and records who exported it", async () => {
    const { text, checksum } = await exportAs("JSON");
    const [invoice] = JSON.parse(text).invoices;
    expect(invoice.fields.map((f: { key: string }) => f.key)).toEqual(["total_amount"]);
    expect(invoice.lineItems).toHaveLength(2);
    expect(invoice.lineItems[0].values.map((v: { key: string }) => v.key)).toEqual(["description", "amount"]);
    expect(invoice.lineItems[0].values[0].value).toBe("Widget");
    expect(text).not.toContain(tenantId);

    const row = await adminPrisma.export.findFirst({ where: { extractionId, format: "JSON" } });
    expect(row).toMatchObject({ checksum, exportedBy: "owner@example.com" });
  });

  it("exports CSV with header fields repeated per line-item row and correct quoting", async () => {
    const { text } = await exportAs("CSV");
    expect(text).toBe(
      "\uFEFFfile_name,total_amount,line_number,line_item_description,line_item_amount\r\n" +
        "export-flow-test.pdf,150.00,1,Widget,100.00\r\n" +
        'export-flow-test.pdf,150.00,2,"Gadget, deluxe",50.00\r\n',
    );
  });

  it("re-exporting an unchanged extraction is byte-identical (re-export gate)", async () => {
    expect((await exportAs("JSON")).checksum).toBe((await exportAs("JSON")).checksum);
    expect((await exportAs("CSV")).checksum).toBe((await exportAs("CSV")).checksum);
  });

  it("refuses documents that are not approved or do not exist", async () => {
    const run = (documentIds: string[]) => exportDocuments({ tenantId, documentIds, format: "CSV", exportedBy: "x" });
    await adminPrisma.document.update({ where: { id: documentId }, data: { status: "NEEDS_REVIEW" } });
    expect(await run([documentId])).toEqual({ ok: false, kind: "NOT_APPROVED" });
    await adminPrisma.document.update({ where: { id: documentId }, data: { status: "APPROVED" } });
    expect(await run([documentId, "missing"])).toEqual({ ok: false, kind: "NOT_FOUND" });
  });
});

describe("csvCell", () => {
  it.each([
    ["=1+1", "'=1+1"],
    ["=HYPERLINK(\"http://evil\",\"x\")", "\"'=HYPERLINK(\"\"http://evil\"\",\"\"x\"\")\""],
    ["+1+cmd|' /C calc'!A0", "'+1+cmd|' /C calc'!A0"],
    ["-2+3+cmd", "'-2+3+cmd"],
    ["@SUM(A1)", "'@SUM(A1)"],
    ["  =1+1", "'  =1+1"],
    ["\t=1+1", "\"'\t=1+1\""],
    ["\r=1", "\"'\r=1\""],
    ["\uFF1D1+1", "'\uFF1D1+1"],
  ])("makes %j harmless", (input, expected) => {
    expect(csvCell(input)).toBe(expected);
  });

  it.each(["-12.50", "+8801700000000", "-1.234,50", "Widget", "", "a=b", "INV-001"])("leaves %j readable", (input) => {
    expect(csvCell(input).replace(/^"|"$/g, "")).toBe(input);
  });
});
