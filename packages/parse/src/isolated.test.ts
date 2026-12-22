import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makePdf } from "../test/make-pdf.js";
import { parseDocumentIsolated } from "./index.js";

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../fixtures/invoices");

describe("parseDocumentIsolated", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "isolated-"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const run = (file: string, options: { maxPages?: number; timeoutMs?: number } = {}) =>
    parseDocumentIsolated(
      { storageUri: file, mimeType: "application/pdf", outputDir: path.join(dir, "out"), maxPages: options.maxPages },
      { timeoutMs: options.timeoutMs ?? 30_000 },
    );

  it("reads a real invoice", async () => {
    const outcome = await run(path.join(FIXTURES, "free_fiber.pdf"));
    expect(outcome.ok && outcome.document.pages.length).toBe(2);
  });

  it("refuses more pages than allowed", async () => {
    expect(await run(path.join(FIXTURES, "free_fiber.pdf"), { maxPages: 1 })).toMatchObject({ ok: false, kind: "TOO_MANY_PAGES" });
  });

  it("gives up after the time limit", async () => {
    const started = Date.now();
    expect(await run(path.join(FIXTURES, "free_fiber.pdf"), { timeoutMs: 50 })).toMatchObject({ ok: false, kind: "TIMEOUT" });
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it("does not render a page that claims to be enormous at full size", async () => {
    const file = path.join(dir, "huge.pdf");
    await writeFile(file, makePdf([["Hello invoice"]], [14_400, 14_400]));
    const outcome = await run(file);
    expect(outcome.ok && outcome.document.pages[0]?.width).toBeLessThanOrEqual(5_000);
  });
});
