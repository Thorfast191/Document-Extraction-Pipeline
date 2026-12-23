import { authDb, withTenant } from "@dep/db";
import { createSchema, INVOICE_FIELDS } from "@dep/schema";

/** Creates a company with the invoice schema. For the operator only: `pnpm company:create` and the admin pages. */
export async function createCompany(name: string): Promise<{ tenantId: string }> {
  const { id: tenantId } = await authDb().tenant.create({ data: { name } });
  const type = await withTenant(tenantId, (tx) => tx.documentType.findUniqueOrThrow({ where: { key: "invoice" } }));
  await createSchema({ tenantId, documentTypeId: type.id, name: "Invoice", fields: INVOICE_FIELDS });
  return { tenantId };
}
