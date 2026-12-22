import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
    await writeFile(file, onePagePdf(14_400, 14_400));
    const outcome = await run(file);
    expect(outcome.ok && outcome.document.pages[0]?.width).toBeLessThanOrEqual(5_000);
  });
});

function onePagePdf(width: number, height: number): string {
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${width} ${height}]/Resources<</Font<</F 4 0 R>>>>/Contents 5 0 R>>`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    "<</Length 45>>stream\nBT /F 24 Tf 50 50 Td (Hello invoice) Tj ET   \nendstream",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj${o}endobj\n`;
    return at;
  });
  const xref = body.length;
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  return `${body}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
}
