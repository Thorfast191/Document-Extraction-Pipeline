import { adminPrisma } from "../src/admin.js";

/** Gives the three restricted roles the passwords from the settings. Runs on every deploy, so changing one is enough. */
const PASSWORDS = { dep_app: "DEP_APP_PASSWORD", dep_auth: "DEP_AUTH_PASSWORD", dep_worker: "DEP_WORKER_PASSWORD" };

async function main(): Promise<void> {
  for (const [role, setting] of Object.entries(PASSWORDS)) {
    const password = process.env[setting];
    if (!password || password.length < 24) throw new Error(`${setting} must be set and at least 24 characters long.`);
    const [row] = await adminPrisma.$queryRaw<Array<{ sql: string }>>`SELECT format('ALTER ROLE %I PASSWORD %L', ${role}, ${password}) AS sql`;
    if (row) await adminPrisma.$executeRawUnsafe(row.sql);
  }
}

main()
  .catch((err: unknown) => {
    // A database error would repeat the statement, and with it the password.
    console.error(err instanceof Error && err.constructor === Error ? err.message : "The role passwords could not be set.");
    process.exitCode = 1;
  })
  .finally(() => adminPrisma.$disconnect());
