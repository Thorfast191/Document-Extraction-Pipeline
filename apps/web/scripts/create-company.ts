import { adminPrisma } from "@dep/db/admin";
import { createCompany } from "../lib/company";
import { createInvitation } from "../lib/team";

/** pnpm company:create "Company name" owner@example.com */
async function main(): Promise<void> {
  const [name, email] = process.argv.slice(2);
  if (!name?.trim() || !email?.includes("@")) {
    console.error('Usage: pnpm company:create "Company name" owner@example.com');
    process.exitCode = 1;
    return;
  }
  const { tenantId } = await createCompany(name.trim());
  const invitation = await createInvitation({ tenantId, companyName: name.trim(), email, role: "OWNER", invitedById: null });
  console.log(
    invitation.emailed
      ? "Company created. The invitation was emailed to the owner."
      : `Company created. Email is not set up, so send the owner this link yourself (works for 7 days):\n${invitation.url}`,
  );
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => adminPrisma.$disconnect().then(() => process.exit()));
