import { adminPrisma } from "@dep/db/admin";

/** pnpm admin:add you@example.com, or pnpm admin:remove you@example.com. The website itself cannot do this. */
async function main(): Promise<void> {
  const [action, address] = process.argv.slice(2);
  if ((action !== "add" && action !== "remove") || !address?.includes("@")) {
    throw new Error("Usage: pnpm admin:add you@example.com, or pnpm admin:remove you@example.com");
  }
  const user = await adminPrisma.user.findUnique({ where: { email: address.trim().toLowerCase() } });
  if (!user) throw new Error("Nobody has an account with this address. Create a company for it first, and accept its invitation.");
  if (action === "add") await adminPrisma.operator.upsert({ where: { userId: user.id }, update: {}, create: { userId: user.id } });
  else await adminPrisma.operator.deleteMany({ where: { userId: user.id } });
  const everyone = await adminPrisma.operator.findMany({ include: { user: true }, orderBy: { createdAt: "asc" } });
  console.log(`Admins now: ${everyone.map((o) => o.user.email).join(", ") || "nobody"}`);
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => adminPrisma.$disconnect());
