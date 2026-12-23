import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteKey, documentKey, getFile, putFile, storageKey, storagePath, StoragePathError, tenantKey } from "./index.js";

describe("storage paths", () => {
  let root: string;
  const before = process.env.STORAGE_DIR;

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "storage-"));
    process.env.STORAGE_DIR = root;
  });
  afterAll(async () => {
    if (before === undefined) delete process.env.STORAGE_DIR;
    else process.env.STORAGE_DIR = before;
    await rm(root, { recursive: true, force: true });
  });

  it.each(["../secret", "tenants/../../secret", "/etc/passwd", "", ".", "a\0b"])("rejects %j", (key) => {
    expect(() => storagePath(key)).toThrow(StoragePathError);
  });

  it("rejects a sibling folder that shares the root's name as a prefix", () => {
    expect(() => storagePath(`../${path.basename(root)}-other/file`)).toThrow(StoragePathError);
    expect(() => storageKey(`${root}-other/file`)).toThrow(StoragePathError);
  });

  it.each(["..", "a/b", "", "a b"])("rejects %j as an id", (id) => {
    expect(() => tenantKey(id)).toThrow(StoragePathError);
    expect(() => documentKey("tenant", id)).toThrow(StoragePathError);
  });

  it("writes, reads and deletes a document's folder", async () => {
    const key = `${documentKey("t1", "d1")}/original.pdf`;
    await putFile(key, Buffer.from("data"));
    expect((await getFile(key)).toString()).toBe("data");
    expect(storageKey(storagePath(key))).toBe(key);
    await deleteKey(documentKey("t1", "d1"));
    await deleteKey(documentKey("t1", "d1"));
    expect(await readdir(storagePath("tenants/t1/documents"))).toEqual([]);
  });
});
