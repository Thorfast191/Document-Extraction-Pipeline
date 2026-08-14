import { PrismaClient, Prisma } from "@prisma/client";

export * from "@prisma/client";

/**
 * Admin client — connects using DATABASE_URL, which points at the
 * migration/seed role (table owner or superuser) and therefore BYPASSES
 * row-level security entirely. Use only for migrations, seeding, and admin
 * tooling. Never for request-scoped or tenant-facing queries.
 */
export const adminPrisma = new PrismaClient();

/**
 * Application client — connects using APP_DATABASE_URL, a non-superuser,
 * non-owner role that Postgres row-level security policies actually apply
 * to. Never call this directly outside of `withTenant`.
 */
const appPrisma = new PrismaClient({
  datasourceUrl: process.env.APP_DATABASE_URL,
});

export type TenantScopedClient = Prisma.TransactionClient;

/**
 * Runs `fn` against the RLS-restricted application role with the Postgres
 * session variable `app.tenant_id` set for the duration of one transaction,
 * so every query inside `fn` is scoped to `tenantId` by row-level security.
 * See prisma/migrations/*_enable_row_level_security/migration.sql for the
 * policies this depends on.
 *
 * `set_config` (a function call) is used instead of `SET LOCAL app.tenant_id
 * = ...` (a statement) specifically because it accepts a bound parameter —
 * `SET` does not, which would otherwise make this an injection risk.
 */
export async function withTenant<T>(
  tenantId: string,
  fn: (tx: TenantScopedClient) => Promise<T>,
): Promise<T> {
  return appPrisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  });
}
