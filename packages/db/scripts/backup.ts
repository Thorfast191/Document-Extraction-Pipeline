import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { resolvePgBinary } from "./pg-binary.js";

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../");
const BACKUPS_ROOT = path.join(REPO_ROOT, "backups");
const UPLOADS_DIR = path.join(REPO_ROOT, "storage", "uploads");

interface BackupManifest {
  createdAt: string;
  dbDump: string;
  uploadsIncluded: boolean;
}

/**
 * Gate 7 (docs/BUILD-SPEC.md): "Backup and restore, including original
 * files in object storage." There is no object storage service yet
 * (docs/RUNBOOK.md), so "original files" means `storage/uploads/` on disk.
 * `pg_dump -Fc` (custom format) is used over plain SQL so `pg_restore` can
 * do a clean `--clean --if-exists` restore without a separate `dropdb`
 * step. Original files are copied rather than tarred — `fs.cp` with
 * `recursive: true` is already dependency-free and sufficient at this
 * scale; a tar/zip dependency isn't justified yet (CLAUDE.md).
 */
async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL is required (the admin/migration connection string).");
    process.exitCode = 1;
    return;
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = path.join(BACKUPS_ROOT, timestamp);
  await mkdir(backupDir, { recursive: true });

  const dumpFile = "db.dump";
  const dumpPath = path.join(backupDir, dumpFile);
  const pgDump = resolvePgBinary("pg_dump");
  console.log(`[backup] dumping database via "${pgDump}" -> ${dumpPath}`);
  await execFileAsync(pgDump, ["-Fc", `--dbname=${databaseUrl}`, "-f", dumpPath]);

  let uploadsIncluded = false;
  if (existsSync(UPLOADS_DIR)) {
    const uploadsDest = path.join(backupDir, "uploads");
    console.log(`[backup] copying original files ${UPLOADS_DIR} -> ${uploadsDest}`);
    await cp(UPLOADS_DIR, uploadsDest, { recursive: true });
    uploadsIncluded = true;
  } else {
    console.log(`[backup] no uploads directory at ${UPLOADS_DIR} yet; skipping original-files backup`);
  }

  const manifest: BackupManifest = {
    createdAt: new Date().toISOString(),
    dbDump: dumpFile,
    uploadsIncluded,
  };
  await writeFile(path.join(backupDir, "manifest.json"), JSON.stringify(manifest, null, 2));

  console.log(`[backup] done: ${backupDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
