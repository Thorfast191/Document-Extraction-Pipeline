import { adminPrisma } from "../src/client.js";

/**
 * Gate 2 seed script: one tenant, one document type, one schema version,
 * three sample documents. Runs as the admin (table-owner) role, which is
 * correct for seeding — RLS is meant to restrict tenant-facing application
 * queries, not setup scripts.
 */
async function main() {
  const documentType = await adminPrisma.documentType.upsert({
    where: { key: "invoice" },
    update: {},
    create: { key: "invoice", label: "Invoice" },
  });

  const tenant = await adminPrisma.tenant.create({
    data: { name: "Acme Corp" },
  });

  const schema = await adminPrisma.schema.create({
    data: {
      tenantId: tenant.id,
      documentTypeId: documentType.id,
      name: "Acme Corp — Invoice v1",
    },
  });

  const schemaVersion = await adminPrisma.schemaVersion.create({
    data: {
      tenantId: tenant.id,
      schemaId: schema.id,
      version: 1,
      isActive: true,
      fields: {
        create: [
          {
            tenantId: tenant.id,
            key: "vendor_name",
            label: "Vendor name",
            type: "STRING",
            required: true,
            groupKey: "parties",
          },
          {
            tenantId: tenant.id,
            key: "invoice_number",
            label: "Invoice number",
            type: "STRING",
            required: true,
            groupKey: "identity_and_dates",
          },
          {
            tenantId: tenant.id,
            key: "invoice_date",
            label: "Invoice date",
            type: "DATE",
            required: true,
            groupKey: "identity_and_dates",
          },
          {
            tenantId: tenant.id,
            key: "due_date",
            label: "Due date",
            type: "DATE",
            required: false,
            groupKey: "identity_and_dates",
          },
          {
            tenantId: tenant.id,
            key: "total_amount",
            label: "Total amount",
            type: "CURRENCY",
            required: true,
            groupKey: "monetary_summary",
            // Confirmed must-never-be-wrong field for invoices — docs/PLAN.md §0.
            neverWrong: true,
          },
        ],
      },
    },
  });

  const sampleDocuments: Array<{ filename: string; storageUri: string }> = [
    {
      filename: "AmazonWebServices.pdf",
      storageUri: "fixtures/invoices/AmazonWebServices.pdf",
    },
    {
      filename: "AzureInterior.pdf",
      storageUri: "fixtures/invoices/AzureInterior.pdf",
    },
    {
      filename: "coolblue1.pdf",
      storageUri: "fixtures/invoices/coolblue1.pdf",
    },
  ];

  for (const doc of sampleDocuments) {
    await adminPrisma.document.create({
      data: {
        tenantId: tenant.id,
        documentTypeId: documentType.id,
        originalFilename: doc.filename,
        storageUri: doc.storageUri,
        status: "UPLOADED",
      },
    });
  }

  console.log("Seeded:");
  console.log(`  tenant:         ${tenant.id} (${tenant.name})`);
  console.log(`  document type:  ${documentType.id} (${documentType.key})`);
  console.log(`  schema version: ${schemaVersion.id} (v${schemaVersion.version})`);
  console.log(`  documents:      ${sampleDocuments.length}`);
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.stack ?? err.message : err);
    process.exit(1);
  })
  .finally(async () => {
    await adminPrisma.$disconnect();
  });
