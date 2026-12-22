import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { storageRoot } from "@dep/storage";
import { connectionFor, toolError } from "./connection.js";
import { resolvePgBinary } from "./pg-binary.js";

const execFileAsync = promisify(execFile);

interface BackupManifest {
  createdAt: string;
  dbDump: string;
  filesIncluded: boolean;
}

/**
 * Restores a backup produced by backup.ts. Destructive by nature
 * (`pg_restore --clean` drops every object in the target database before
 * recreating it), so this defaults to a dry run that only prints what it
 * would do — pass --yes to actually execute. Never run this against a
 * database anyone still needs without confirming the target first.
 */
async function main(): Promise<void> {
  const backupDirArg = process.argv[2];
  const confirmed = process.argv.includes("--yes");

  if (!backupDirArg) {
    console.error("Usage: tsx restore.ts <backup-dir> [--yes]");
    process.exitCode = 1;
    return;
  }

  const backupDir = path.isAbsolute(backupDirArg) ? backupDirArg : path.resolve(process.cwd(), backupDirArg);
  const manifestPath = path.join(backupDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    console.error(`No manifest.json found at ${backupDir} — is this a directory produced by backup.ts?`);
    process.exitCode = 1;
    return;
  }
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as BackupManifest;

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL is required (the admin/migration connection string).");
    process.exitCode = 1;
    return;
  }

  const dumpPath = path.join(backupDir, manifest.dbDump);

  if (!confirmed) {
    console.log(`[restore] DRY RUN — nothing was changed. This would:`);
    console.log(`[restore]   1. DROP and recreate every object in the database at DATABASE_URL, from ${dumpPath}`);
    if (manifest.filesIncluded) {
      console.log(`[restore]   2. Overwrite ${storageRoot()} with the contents of ${path.join(backupDir, "files")}`);
    }
    console.log(`[restore] Re-run with --yes to actually do this.`);
    return;
  }

  const pgRestore = resolvePgBinary("pg_restore");
  console.log(`[restore] restoring database via "${pgRestore}" from ${dumpPath}`);
  const { url, env } = connectionFor(databaseUrl);
  // All or nothing: a failed restore leaves the database as it was. Role grants are left out,
  // because on a new server the roles do not exist yet; create-roles.sql makes both.
  const how = ["--clean", "--if-exists", "--single-transaction", "--no-owner", "--no-privileges"];
  await execFileAsync(pgRestore, [...how, `--dbname=${url}`, dumpPath], { env });

  if (manifest.filesIncluded) {
    console.log(`[restore] restoring original files -> ${storageRoot()}`);
    await cp(path.join(backupDir, "files"), storageRoot(), { recursive: true });
  }

  console.log("[restore] done. Now run packages/db/scripts/create-roles.sql: the app has no access until you do.");
}

main().catch((err: unknown) => {
  console.error(`[restore] FAILED: ${toolError(err)}`);
  process.exitCode = 1;
});
