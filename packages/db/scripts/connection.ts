/**
 * Splits the password out of a database URL, so it is passed to pg_dump through
 * the environment. On the command line, every user of the machine could see it,
 * and an error message would print it.
 */
export function connectionFor(databaseUrl: string): { url: string; env: NodeJS.ProcessEnv } {
  const url = new URL(databaseUrl);
  const password = decodeURIComponent(url.password);
  url.password = "";
  return { url: url.toString(), env: { ...process.env, ...(password ? { PGPASSWORD: password } : {}) } };
}

/** What the database tool itself said, without the command that was run. */
export function toolError(err: unknown): string {
  if (err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string" && err.stderr.trim()) {
    return err.stderr.trim();
  }
  return err instanceof Error && "code" in err && err.code === "ENOENT"
    ? "The PostgreSQL tools were not found. Set PG_BIN_DIR (see .env.example)."
    : "Unknown error.";
}
