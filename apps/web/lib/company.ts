import { adminPrisma } from "@dep/db/admin";
import { createSchema, INVOICE_FIELDS } from "@dep/schema";

/**
 * Creates a company with the invoice schema. Uses the admin connection, so it is
 * only for operator scripts and tests: no web route may import this file.
 */
export async function createCompany(name: string): Promise<{ tenantId: string }> {
  const type = await adminPrisma.documentType.upsert({
    where: { key: "invoice" },
    update: {},
    create: { key: "invoice", label: "Invoice" },
  });
  const tenant = await adminPrisma.tenant.create({ data: { name } });
  await createSchema({ tenantId: tenant.id, documentTypeId: type.id, name: "Invoice", fields: INVOICE_FIELDS });
  return { tenantId: tenant.id };
}
