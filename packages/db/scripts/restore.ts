import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { resolvePgBinary } from "./pg-binary.js";

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../");
const UPLOADS_DIR = path.join(REPO_ROOT, "storage", "uploads");

interface BackupManifest {
  createdAt: string;
  dbDump: string;
  uploadsIncluded: boolean;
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
    if (manifest.uploadsIncluded) {
      console.log(`[restore]   2. Overwrite ${UPLOADS_DIR} with the contents of ${path.join(backupDir, "uploads")}`);
    }
    console.log(`[restore] Re-run with --yes to actually do this.`);
    return;
  }

  const pgRestore = resolvePgBinary("pg_restore");
  console.log(`[restore] restoring database via "${pgRestore}" from ${dumpPath}`);
  await execFileAsync(pgRestore, ["--clean", "--if-exists", `--dbname=${databaseUrl}`, dumpPath]);

  if (manifest.uploadsIncluded) {
    console.log(`[restore] restoring original files -> ${UPLOADS_DIR}`);
    await cp(path.join(backupDir, "uploads"), UPLOADS_DIR, { recursive: true });
  }

  console.log(`[restore] done.`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
