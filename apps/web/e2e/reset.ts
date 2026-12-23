import { adminPrisma } from "@dep/db/admin";
import { removeCompany } from "../test/harness";

/** Removes what earlier browser tests left in the test database, and nothing else. */
async function main(): Promise<void> {
  if (!new URL(process.env.DATABASE_URL ?? "").pathname.includes("test")) throw new Error("Browser tests need the test database.");
  // Every run comes from this computer, so a few runs in a row would reach the limits meant for strangers.
  await adminPrisma.rateLimit.deleteMany({ where: { OR: [{ key: { contains: "127.0.0.1" } }, { key: { contains: "::1" } }] } });
  const companies = await adminPrisma.tenant.findMany({
    where: { invitations: { some: { email: { startsWith: "e2e-", endsWith: "@example.test" } } } },
    select: { id: true },
  });
  for (const { id } of companies) await removeCompany(id);
  await adminPrisma.$disconnect();
}

void main();
