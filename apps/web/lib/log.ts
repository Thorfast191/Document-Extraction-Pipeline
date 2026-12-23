import { randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";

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
  const line = JSON.stringify({ level: "error", at: new Date().toISOString(), where, reference, name: error.name, code, ...ids, frames });
  console.error(line);
  countForMonitor(line);
  return reference;
}

/** The monitor counts these lines and emails the owner. */
function countForMonitor(line: string): void {
  if (!process.env.STATUS_DIR) return;
  try {
    appendFileSync(`${process.env.STATUS_DIR}/errors.log`, `${line}\n`);
  } catch {
    // The line is in the normal log already, and logging must never break a request.
  }
}

export function logInfo(event: string, fields: Record<string, string | number | boolean | null> = {}): void {
  console.log(JSON.stringify({ level: "info", event, ...fields }));
}
