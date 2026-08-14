import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parseDocument } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../");

/**
 * Gate 7 (docs/BUILD-SPEC.md): corrupt, encrypted, and empty files must fail
 * with a clear admin-facing message rather than crash the worker. Encrypted
 * PDFs aren't covered by a fixture here (constructing a real
 * password-protected PDF byte-for-byte is out of scope for a unit test) —
 * classification for that case is a direct mapping from pdfjs's documented
 * `PasswordException.name`, exercised at the source in packages/parse/src/index.ts.
 */
describe("parseDocument failure handling", () => {
  let tmpDir: string;

  afterEach(async () => {
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  });

  it("reports EMPTY_FILE for a zero-byte upload instead of throwing", async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "dep-parse-test-"));
    const filePath = path.join(tmpDir, "empty.pdf");
    await writeFile(filePath, Buffer.alloc(0));

    const outcome = await parseDocument({
      storageUri: filePath,
      mimeType: "application/pdf",
      outputDir: path.join(tmpDir, "out"),
    });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.kind).toBe("EMPTY_FILE");
    }
  });

  it("reports CORRUPT for a malformed PDF instead of throwing", async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "dep-parse-test-"));
    const filePath = path.join(tmpDir, "garbage.pdf");
    await writeFile(filePath, Buffer.from("this is not a pdf file at all, just plain bytes"));

    const outcome = await parseDocument({
      storageUri: filePath,
      mimeType: "application/pdf",
      outputDir: path.join(tmpDir, "out"),
    });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.kind).toBe("CORRUPT");
    }
  });

  it("reports UNSUPPORTED_TYPE for an unrecognized mime type", async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "dep-parse-test-"));
    const filePath = path.join(tmpDir, "file.xyz");
    await writeFile(filePath, Buffer.from("some content"));

    const outcome = await parseDocument({
      storageUri: filePath,
      mimeType: "application/x-not-a-real-type",
      outputDir: path.join(tmpDir, "out"),
    });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.kind).toBe("UNSUPPORTED_TYPE");
    }
  });

  it("still parses a real fixture successfully (ok:true path unaffected)", async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "dep-parse-test-"));
    const fixturePath = path.join(REPO_ROOT, "fixtures", "invoices", "AzureInterior.pdf");

    const outcome = await parseDocument({
      storageUri: fixturePath,
      mimeType: "application/pdf",
      outputDir: path.join(tmpDir, "out"),
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.document.pages.length).toBeGreaterThan(0);
    }
  });
});
