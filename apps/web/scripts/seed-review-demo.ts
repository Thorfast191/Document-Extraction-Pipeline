import path from "node:path";
import { fileURLToPath } from "node:url";
import { adminPrisma } from "@dep/db";
import { parseDocument } from "@dep/parse";
import { groundValue } from "@dep/extract";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../");
const FIXTURE_PATH = path.join(REPO_ROOT, "fixtures", "invoices", "AzureInterior.pdf");
const STORAGE_DIR = path.join(REPO_ROOT, "storage", "review-demo");
const DEMO_TENANT_ID = "review-demo-tenant";

/**
 * Seeds one real, fully-parsed document with real bounding boxes into the
 * database so the Phase 5 review UI has something genuine to render — not
 * a mock. Two fields are deliberately seeded with wrong values so there is
 * something real to correct. Idempotent: clears its own previous run first.
 */
async function main() {
  await cleanup();

  const documentType = await adminPrisma.documentType.upsert({
    where: { key: "invoice" },
    update: {},
    create: { key: "invoice", label: "Invoice" },
  });

  const tenant = await adminPrisma.tenant.create({ data: { id: DEMO_TENANT_ID, name: "Review Demo Tenant" } });

  const schema = await adminPrisma.schema.create({
    data: { tenantId: tenant.id, documentTypeId: documentType.id, name: "Review Demo Schema" },
  });
  const schemaVersion = await adminPrisma.schemaVersion.create({
    data: { tenantId: tenant.id, schemaId: schema.id, version: 1, isActive: true },
  });

  const fieldDefs = [
    { key: "invoice_number", label: "Invoice number", type: "STRING" as const, groupKey: "identity_and_dates" },
    { key: "invoice_date", label: "Invoice date", type: "DATE" as const, groupKey: "identity_and_dates" },
    { key: "vendor_name", label: "Vendor name", type: "STRING" as const, groupKey: "parties" },
    {
      key: "total_amount",
      label: "Total amount",
      type: "CURRENCY" as const,
      groupKey: "monetary_summary",
      neverWrong: true,
    },
  ];
  const fields = await Promise.all(
    fieldDefs.map((f) =>
      adminPrisma.field.create({ data: { tenantId: tenant.id, schemaVersionId: schemaVersion.id, ...f } }),
    ),
  );

  const document = await adminPrisma.document.create({
    data: {
      tenantId: tenant.id,
      documentTypeId: documentType.id,
      originalFilename: "AzureInterior.pdf",
      storageUri: FIXTURE_PATH,
      status: "NEEDS_REVIEW",
    },
  });

  const parseOutcome = await parseDocument({ storageUri: FIXTURE_PATH, mimeType: "application/pdf", outputDir: STORAGE_DIR });
  if (!parseOutcome.ok) {
    throw new Error(`Demo fixture failed to parse [${parseOutcome.kind}]: ${parseOutcome.reason}`);
  }
  const parsed = parseOutcome.document;

  const pageRows = await Promise.all(
    parsed.pages.map((p) =>
      adminPrisma.page.create({
        data: {
          tenantId: tenant.id,
          documentId: document.id,
          pageNumber: p.pageNumber,
          width: p.width,
          height: p.height,
          imageUri: p.imageUri,
        },
      }),
    ),
  );

  const extraction = await adminPrisma.extraction.create({
    data: { tenantId: tenant.id, documentId: document.id, schemaVersionId: schemaVersion.id, status: "NEEDS_REVIEW" },
  });

  // Verified by hand against the fixture (docs/PLAN.md fixture analysis).
  // vendor_name and total_amount are deliberately shown wrong so there's a
  // real correction to make.
  const shownValues: Record<string, string> = {
    invoice_number: "INV/2023/03/0008",
    invoice_date: "03/20/2023",
    vendor_name: "Global Wholesaler",
    total_amount: "$27.84",
  };

  for (const field of fields) {
    const shown = shownValues[field.key]!;
    const grounding = await groundValue(shown, parsed);
    const page = grounding ? pageRows.find((p) => p.pageNumber === grounding.pageNumber) : undefined;

    await adminPrisma.extractionField.create({
      data: {
        tenantId: tenant.id,
        extractionId: extraction.id,
        fieldId: field.id,
        value: shown,
        normalizedValue: shown,
        grounded: grounding !== null,
        pageId: page?.id,
        bboxX: grounding?.bbox.x,
        bboxY: grounding?.bbox.y,
        bboxWidth: grounding?.bbox.width,
        bboxHeight: grounding?.bbox.height,
      },
    });
  }

  const reviewItem = await adminPrisma.reviewItem.create({
    data: { tenantId: tenant.id, extractionId: extraction.id, status: "PENDING", priority: 0 },
  });

  console.log("Review demo seeded:");
  console.log(`  tenantId: ${tenant.id}`);
  console.log(`  extractionId: ${extraction.id}`);
  console.log(`  reviewItemId: ${reviewItem.id}`);
  console.log(
    `  Open http://localhost:3000/review/${extraction.id}?tenantId=${tenant.id}&reviewItemId=${reviewItem.id}`,
  );
}

async function cleanup() {
  const existing = await adminPrisma.tenant.findUnique({ where: { id: DEMO_TENANT_ID } });
  if (!existing) return;
  await adminPrisma.correction.deleteMany({ where: { tenantId: DEMO_TENANT_ID } });
  await adminPrisma.validation.deleteMany({ where: { tenantId: DEMO_TENANT_ID } });
  await adminPrisma.reviewItem.deleteMany({ where: { tenantId: DEMO_TENANT_ID } });
  await adminPrisma.extractionField.deleteMany({ where: { tenantId: DEMO_TENANT_ID } });
  await adminPrisma.extraction.deleteMany({ where: { tenantId: DEMO_TENANT_ID } });
  await adminPrisma.page.deleteMany({ where: { tenantId: DEMO_TENANT_ID } });
  await adminPrisma.document.deleteMany({ where: { tenantId: DEMO_TENANT_ID } });
  await adminPrisma.field.deleteMany({ where: { tenantId: DEMO_TENANT_ID } });
  await adminPrisma.schemaVersion.deleteMany({ where: { tenantId: DEMO_TENANT_ID } });
  await adminPrisma.schema.deleteMany({ where: { tenantId: DEMO_TENANT_ID } });
  await adminPrisma.tenant.delete({ where: { id: DEMO_TENANT_ID } });
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? (err.stack ?? err.message) : err);
    process.exit(1);
  })
  .finally(async () => {
    await adminPrisma.$disconnect();
  });
