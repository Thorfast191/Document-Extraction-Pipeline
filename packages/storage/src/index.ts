import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Customer files on disk. Everything is addressed by a key relative to the
 * storage root, and every key is checked to stay inside it. Keys are built here
 * from database ids, never from a file name or path the browser sent.
 *
 *   tenants/<tenantId>/documents/<documentId>/original.<ext>
 *   tenants/<tenantId>/documents/<documentId>/pages/page-<n>.png
 */

export class StoragePathError extends Error {
  constructor() {
    super("Storage path is not allowed.");
    this.name = "StoragePathError";
  }
}

export function storageRoot(): string {
  const configured = process.env.STORAGE_DIR;
  if (configured) return path.resolve(configured);
  if (process.env.NODE_ENV === "production") throw new Error("STORAGE_DIR is not set.");
  let dir = process.cwd();
  while (!existsSync(path.join(dir, "pnpm-workspace.yaml"))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error("STORAGE_DIR is not set and the project folder was not found.");
    dir = parent;
  }
  return path.join(dir, "storage");
}

/** Absolute path for a stored key, or a StoragePathError if it would leave the storage root. */
export function storagePath(key: string): string {
  const root = storageRoot();
  const full = path.resolve(root, key);
  if (key === "" || key.includes("\0") || !full.startsWith(root + path.sep)) throw new StoragePathError();
  return full;
}

export function storageKey(absolutePath: string): string {
  const key = path.relative(storageRoot(), absolutePath);
  storagePath(key);
  return key;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

function segment(id: string): string {
  if (!ID.test(id)) throw new StoragePathError();
  return id;
}

export function tenantKey(tenantId: string): string {
  return path.join("tenants", segment(tenantId));
}

export function documentKey(tenantId: string, documentId: string): string {
  return path.join(tenantKey(tenantId), "documents", segment(documentId));
}

export async function putFile(key: string, data: Uint8Array): Promise<void> {
  const full = storagePath(key);
  await mkdir(path.dirname(full), { recursive: true, mode: 0o700 });
  await writeFile(full, data, { mode: 0o600 });
}

export async function getFile(key: string): Promise<Buffer> {
  return readFile(storagePath(key));
}

/** Deletes a file or folder. Missing files are not an error, so a delete can be retried. */
export async function deleteKey(key: string): Promise<void> {
  await rm(storagePath(key), { recursive: true, force: true });
}
