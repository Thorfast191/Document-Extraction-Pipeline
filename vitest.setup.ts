// Tests create and delete companies. They must never run against real data.
const name = URL.canParse(process.env.DATABASE_URL ?? "") ? new URL(process.env.DATABASE_URL ?? "").pathname.slice(1) : "";
if (process.env.DATABASE_URL && !name.includes("test")) {
  throw new Error(`Tests need their own database with "test" in its name (docs/RUNBOOK.md). Refusing to use "${name}".`);
}
