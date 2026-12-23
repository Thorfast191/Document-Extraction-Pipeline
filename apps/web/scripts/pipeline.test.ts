import path from "node:path";
import { copyFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminPrisma } from "@dep/db/admin";
import { storagePath } from "@dep/storage";
import { runExtractionPipeline } from "./pipeline.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../");

async function storeFixture(name: string): Promise<string> {
  const key = path.join("test", name);
  await mkdir(path.dirname(storagePath(key)), { recursive: true });
  await copyFile(path.join(REPO_ROOT, "fixtures", name), storagePath(key));
  return key;
}

/**
 * Exercises the real pipeline (the previously-missing "worker" logic) end
 * to end against the database and a real local Ollama call — proving
 * upload -> parse -> extract -> validate -> confidence -> route actually
 * runs and persists correctly, not just that the pieces typecheck.
 * Extracted *values* aren't asserted exactly: llava's output isn't
 * deterministic run-to-run and its accuracy on this fixture set is
 * unverified until Gate 4's real eval numbers land — this test asserts
 * structural correctness (rows persisted, statuses consistent, no crash)
 * instead.
 */
describe("runExtractionPipeline", () => {
  let tenantId: string;
  let documentTypeId: string;
  let schemaVersionId: string;

  beforeAll(async () => {
    const documentType = await adminPrisma.documentType.upsert({
      where: { key: "invoice" },
      update: {},
      create: { key: "invoice", label: "Invoice" },
    });
    documentTypeId = documentType.id;

    const tenant = await adminPrisma.tenant.create({ data: { name: "Pipeline Test Tenant" } });
    tenantId = tenant.id;

    const schema = await adminPrisma.schema.create({
      data: { tenantId, documentTypeId, name: "Pipeline Test Schema" },
    });
    const schemaVersion = await adminPrisma.schemaVersion.create({
      data: { tenantId, schemaId: schema.id, version: 1, isActive: true },
    });
    schemaVersionId = schemaVersion.id;

    await adminPrisma.field.createMany({
      data: [
        { tenantId, schemaVersionId, key: "vendor_name", label: "Vendor name", type: "STRING", groupKey: "parties" },
        {
          tenantId,
          schemaVersionId,
          key: "total_amount",
          label: "Total amount",
          type: "CURRENCY",
          groupKey: "monetary_summary",
          neverWrong: true,
        },
      ],
    });
  });

  afterAll(async () => {
    await adminPrisma.llmCall.deleteMany({ where: { tenantId } });
    await adminPrisma.reviewItem.deleteMany({ where: { tenantId } });
    await adminPrisma.validation.deleteMany({ where: { tenantId } });
    await adminPrisma.extractionLineItemValue.deleteMany({ where: { tenantId } });
    await adminPrisma.extractionLineItem.deleteMany({ where: { tenantId } });
    await adminPrisma.extractionField.deleteMany({ where: { tenantId } });
    await adminPrisma.extraction.deleteMany({ where: { tenantId } });
    await adminPrisma.page.deleteMany({ where: { tenantId } });
    await adminPrisma.document.deleteMany({ where: { tenantId } });
    await adminPrisma.field.deleteMany({ where: { tenantId } });
    await adminPrisma.schemaVersion.deleteMany({ where: { tenantId } });
    await adminPrisma.schema.deleteMany({ where: { tenantId } });
    await adminPrisma.tenant.delete({ where: { id: tenantId } });
    await adminPrisma.$disconnect();
  });

  it(
    "parses, extracts, validates, and routes a real fixture without crashing",
    async () => {
      const storageUri = await storeFixture("invoices/AzureInterior.pdf");
      const document = await adminPrisma.document.create({
        data: {
          tenantId,
          documentTypeId,
          originalFilename: "AzureInterior.pdf",
          storageUri,
          status: "UPLOADED",
        },
      });

      const outcome = await runExtractionPipeline(tenantId, document.id);
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;

      expect(["AUTO_APPROVED", "NEEDS_REVIEW"]).toContain(outcome.extractionStatus);

      const fields = await adminPrisma.extractionField.findMany({
        where: { extractionId: outcome.extractionId },
        include: { field: true },
      });
      expect(fields).toHaveLength(2);
      for (const f of fields) {
        expect(f.confidence).not.toBeNull();
        expect(f.confidence!).toBeGreaterThanOrEqual(0);
        expect(f.confidence!).toBeLessThanOrEqual(1);
      }

      const updatedDocument = await adminPrisma.document.findUniqueOrThrow({ where: { id: document.id } });
      expect(updatedDocument.pageCount).toBe(1);

      const reviewItems = await adminPrisma.reviewItem.findMany({ where: { extractionId: outcome.extractionId } });
      if (outcome.extractionStatus === "NEEDS_REVIEW") {
        expect(updatedDocument.status).toBe("NEEDS_REVIEW");
        expect(reviewItems).toHaveLength(1);
      } else {
        expect(updatedDocument.status).toBe("APPROVED");
        expect(reviewItems).toHaveLength(0);
      }
    },
    60000,
  );

  it("fails a corrupt/empty file cleanly with a persisted reason, not a crash", async () => {
    const document = await adminPrisma.document.create({
      data: {
        tenantId,
        documentTypeId,
        originalFilename: "empty.pdf",
        storageUri: "test/does-not-exist.pdf",
        status: "UPLOADED",
      },
    });

    const outcome = await runExtractionPipeline(tenantId, document.id);
    expect(outcome.ok).toBe(false);

    const updatedDocument = await adminPrisma.document.findUniqueOrThrow({ where: { id: document.id } });
    expect(updatedDocument.status).toBe("FAILED");
    expect(updatedDocument.failureReason).toBeTruthy();
  });

  it(
    "reprocessing a document links via reprocessedFromId and closes out the prior review item instead of duplicating",
    async () => {
      const storageUri = await storeFixture("invoices/AzureInterior.pdf");
      const document = await adminPrisma.document.create({
        data: {
          tenantId,
          documentTypeId,
          originalFilename: "AzureInterior-reprocess.pdf",
          storageUri,
          status: "UPLOADED",
        },
      });

      const firstOutcome = await runExtractionPipeline(tenantId, document.id);
      expect(firstOutcome.ok).toBe(true);
      if (!firstOutcome.ok) return;

      await adminPrisma.document.update({ where: { id: document.id }, data: { status: "UPLOADED" } });
      const secondOutcome = await runExtractionPipeline(tenantId, document.id);
      expect(secondOutcome.ok).toBe(true);
      if (!secondOutcome.ok) return;

      expect(secondOutcome.extractionId).not.toBe(firstOutcome.extractionId);

      const secondExtraction = await adminPrisma.extraction.findUniqueOrThrow({
        where: { id: secondOutcome.extractionId },
      });
      expect(secondExtraction.reprocessedFromId).toBe(firstOutcome.extractionId);

      const extractionsForDocument = await adminPrisma.extraction.findMany({ where: { documentId: document.id } });
      expect(extractionsForDocument).toHaveLength(2);

      if (firstOutcome.extractionStatus === "NEEDS_REVIEW") {
        const firstReviewItems = await adminPrisma.reviewItem.findMany({
          where: { extractionId: firstOutcome.extractionId },
        });
        expect(firstReviewItems.every((r) => r.status === "DONE")).toBe(true);
      }
    },
    90000,
  );

  it("fails cleanly when no active schema exists for the document type", async () => {
    const otherType = await adminPrisma.documentType.upsert({
      where: { key: "receipt" },
      update: {},
      create: { key: "receipt", label: "Receipt" },
    });

    const document = await adminPrisma.document.create({
      data: {
        tenantId,
        documentTypeId: otherType.id,
        originalFilename: "no-schema.jpg",
        storageUri: await storeFixture("receipts/000.jpg"),
        status: "UPLOADED",
      },
    });

    const outcome = await runExtractionPipeline(tenantId, document.id);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.kind).toBe("NO_SCHEMA");

    const updatedDocument = await adminPrisma.document.findUniqueOrThrow({ where: { id: document.id } });
    expect(updatedDocument.status).toBe("FAILED");
  });
});
