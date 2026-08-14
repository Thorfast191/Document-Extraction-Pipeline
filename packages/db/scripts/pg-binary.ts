import { existsSync } from "node:fs";
import path from "node:path";

const WINDOWS_CANDIDATE_DIRS = [
  "C:\\Program Files\\PostgreSQL\\17\\bin",
  "C:\\Program Files\\PostgreSQL\\16\\bin",
  "C:\\Program Files\\PostgreSQL\\15\\bin",
];

/**
 * `pg_dump`/`pg_restore` aren't reliably on PATH on Windows dev machines
 * even when installed (see docs/RUNBOOK.md's psql.exe note) — checks
 * PG_BIN_DIR first, then common Windows install locations, then falls back
 * to bare PATH lookup (the correct default on Linux/macOS CI and servers).
 */
export function resolvePgBinary(name: "pg_dump" | "pg_restore"): string {
  const exeName = process.platform === "win32" ? `${name}.exe` : name;

  if (process.env.PG_BIN_DIR) {
    return path.join(process.env.PG_BIN_DIR, exeName);
  }

  if (process.platform === "win32") {
    for (const dir of WINDOWS_CANDIDATE_DIRS) {
      const candidate = path.join(dir, exeName);
      if (existsSync(candidate)) return candidate;
    }
  }

  return name;
}
