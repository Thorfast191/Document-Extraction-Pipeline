import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminPrisma } from "@dep/db";
import { enqueueForReview, listReviewQueue, recordCorrection } from "./index.js";

/**
 * Exercises the real Phase 5 flow end to end against the database: an
 * extraction with a wrong total gets enqueued for review, a human
 * correction is recorded, and the record is re-validated — proving the
 * "after correction, re-validated before approval" requirement actually
 * works (docs/PLAN.md §5), not just that the functions typecheck.
 */
describe("review queue and corrections", () => {
  let tenantId: string;
  let documentTypeId: string;
  let schemaVersionId: string;
  let extractionId: string;
  let totalExtractionFieldId: string;

  beforeAll(async () => {
    const documentType = await adminPrisma.documentType.upsert({
      where: { key: "invoice" },
      update: {},
      create: { key: "invoice", label: "Invoice" },
    });
    documentTypeId = documentType.id;

    const tenant = await adminPrisma.tenant.create({ data: { name: "Review Flow Test Tenant" } });
    tenantId = tenant.id;

    const schema = await adminPrisma.schema.create({
      data: { tenantId, documentTypeId, name: "Review Flow Test Schema" },
    });
    const schemaVersion = await adminPrisma.schemaVersion.create({
      data: { tenantId, schemaId: schema.id, version: 1, isActive: true },
    });
    schemaVersionId = schemaVersion.id;

    const subtotalField = await adminPrisma.field.create({
      data: { tenantId, schemaVersionId, key: "subtotal", label: "Subtotal", type: "CURRENCY", groupKey: "monetary_summary" },
    });
    const taxField = await adminPrisma.field.create({
      data: { tenantId, schemaVersionId, key: "tax_amount", label: "Tax", type: "CURRENCY", groupKey: "monetary_summary" },
    });
    const totalField = await adminPrisma.field.create({
      data: {
        tenantId,
        schemaVersionId,
        key: "total_amount",
        label: "Total",
        type: "CURRENCY",
        groupKey: "monetary_summary",
        neverWrong: true,
      },
    });
    const document = await adminPrisma.document.create({
      data: {
        tenantId,
        documentTypeId,
        originalFilename: "review-flow-test.pdf",
        storageUri: "test/review-flow-test.pdf",
        status: "UPLOADED",
      },
    });

    const extraction = await adminPrisma.extraction.create({
      data: { tenantId, documentId: document.id, schemaVersionId, status: "NEEDS_REVIEW" },
    });
    extractionId = extraction.id;

    await adminPrisma.extractionField.create({
      data: { tenantId, extractionId, fieldId: subtotalField.id, value: "100.00", normalizedValue: "100.00" },
    });
    await adminPrisma.extractionField.create({
      data: { tenantId, extractionId, fieldId: taxField.id, value: "10.00", normalizedValue: "10.00" },
    });
    const totalExtractionField = await adminPrisma.extractionField.create({
      // Deliberately wrong: subtotal + tax = 110.00, not 999.00.
      data: { tenantId, extractionId, fieldId: totalField.id, value: "999.00", normalizedValue: "999.00" },
    });
    totalExtractionFieldId = totalExtractionField.id;
  });

  afterAll(async () => {
    await adminPrisma.correction.deleteMany({ where: { tenantId } });
    await adminPrisma.validation.deleteMany({ where: { tenantId } });
    await adminPrisma.reviewItem.deleteMany({ where: { tenantId } });
    await adminPrisma.extractionField.deleteMany({ where: { tenantId } });
    await adminPrisma.extraction.deleteMany({ where: { tenantId } });
    await adminPrisma.document.deleteMany({ where: { tenantId } });
    await adminPrisma.field.deleteMany({ where: { tenantId } });
    await adminPrisma.schemaVersion.deleteMany({ where: { tenantId } });
    await adminPrisma.schema.deleteMany({ where: { tenantId } });
    await adminPrisma.tenant.delete({ where: { id: tenantId } });
    await adminPrisma.$disconnect();
  });

  it("enqueues, corrects, and re-validates", async () => {
    const queueItem = await enqueueForReview({ tenantId, extractionId, priority: 0 });
    expect(queueItem.status).toBe("PENDING");
    expect(queueItem.originalFilename).toBe("review-flow-test.pdf");

    const queue = await listReviewQueue(tenantId);
    expect(queue.map((i) => i.reviewItemId)).toContain(queueItem.reviewItemId);

    const results = await recordCorrection({
      reviewItemId: queueItem.reviewItemId,
      tenantId,
      extractionFieldId: totalExtractionFieldId,
      originalValue: "999.00",
      correctedValue: "110.00",
      correctedBy: "test-reviewer",
    });

    const arithmeticResult = results.find((r) => r.ruleKey === "subtotal_plus_tax_equals_total");
    expect(arithmeticResult?.status).toBe("PASS");

    const updatedField = await adminPrisma.extractionField.findUniqueOrThrow({
      where: { id: totalExtractionFieldId },
    });
    expect(updatedField.value).toBe("110.00");

    const corrections = await adminPrisma.correction.findMany({ where: { reviewItemId: queueItem.reviewItemId } });
    expect(corrections).toHaveLength(1);
    expect(corrections[0]?.originalValue).toBe("999.00");
    expect(corrections[0]?.correctedValue).toBe("110.00");
    expect(corrections[0]?.correctedBy).toBe("test-reviewer");

    const persistedValidations = await adminPrisma.validation.findMany({ where: { extractionId } });
    expect(persistedValidations.some((v) => v.ruleKey === "subtotal_plus_tax_equals_total" && v.status === "PASS")).toBe(
      true,
    );
  });
});
