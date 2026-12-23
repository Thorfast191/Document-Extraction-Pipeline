import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { storageRoot } from "@dep/storage";
import { connectionFor, toolError } from "./connection.js";
import { resolvePgBinary } from "./pg-binary.js";

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../");
const BACKUPS_ROOT = path.join(REPO_ROOT, "backups");

interface BackupManifest {
  createdAt: string;
  dbDump: string;
  /** Everything in STORAGE_DIR: original uploads and page images. */
  filesIncluded: boolean;
}

/**
 * Copies the whole database and every stored customer file into
 * backups/<time>/. The result is NOT encrypted: treat it like the live data.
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
  await mkdir(backupDir, { recursive: true, mode: 0o700 });

  const dumpFile = "db.dump";
  const dumpPath = path.join(backupDir, dumpFile);
  const pgDump = resolvePgBinary("pg_dump");
  console.log(`[backup] dumping database via "${pgDump}" -> ${dumpPath}`);
  const { url, env } = connectionFor(databaseUrl);
  await execFileAsync(pgDump, ["-Fc", `--dbname=${url}`, "-f", dumpPath], { env });

  const files = storageRoot();
  const filesIncluded = existsSync(files);
  if (filesIncluded) await cp(files, path.join(backupDir, "files"), { recursive: true });

  const manifest: BackupManifest = {
    createdAt: new Date().toISOString(),
    dbDump: dumpFile,
    filesIncluded,
  };
  await writeFile(path.join(backupDir, "manifest.json"), JSON.stringify(manifest, null, 2));

  console.log(`[backup] done: ${backupDir}`);
}

main().catch((err: unknown) => {
  console.error(`[backup] FAILED: ${toolError(err)}`);
  process.exitCode = 1;
});
