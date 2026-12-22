import { randomBytes } from "node:crypto";

/**
 * Logging that is safe in production: ids, error types and code locations only.
 * Error *messages* are left out because database and parser errors can quote
 * invoice values or file names.
 */
export function logError(where: string, err: unknown, ids: Record<string, string> = {}): string {
  const reference = randomBytes(4).toString("hex");
  const error = err instanceof Error ? err : new Error("Non-error thrown");
  const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
  const frames = (error.stack ?? "")
    .split("\n")
    .filter((line) => /^\s+at /.test(line))
    .slice(0, 6)
    .map((line) => line.trim());
  console.error(JSON.stringify({ level: "error", where, reference, name: error.name, code, ...ids, frames }));
  return reference;
}

export function logInfo(event: string, fields: Record<string, string | number | boolean | null> = {}): void {
  console.log(JSON.stringify({ level: "info", event, ...fields }));
}
