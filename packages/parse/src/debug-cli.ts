import { readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "./index.js";
import { renderDebugOverlays } from "./overlay.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../");
const FIXTURES_DIR = path.join(REPO_ROOT, "fixtures");
const OUTPUT_DIR = path.join(__dirname, "..", ".debug-output");

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
};

interface FixtureReport {
  documentType: string;
  file: string;
  pages: number;
  pageStatuses: string[];
  unprocessedReasons: string[];
  blockCounts: Record<string, number>;
  tableRegionsFound: number;
  overlayPaths: string[];
  error?: string;
}

/** Runs the parser across every fixture and produces Gate 3 evidence. */
async function run() {
  const documentTypeDirs = await readdir(FIXTURES_DIR, { withFileTypes: true });
  const reports: FixtureReport[] = [];

  for (const dirEntry of documentTypeDirs) {
    if (!dirEntry.isDirectory()) continue;
    const documentType = dirEntry.name;
    const dirPath = path.join(FIXTURES_DIR, documentType);
    const files = await readdir(dirPath);

    for (const file of files) {
      const ext = path.extname(file).toLowerCase();
      const mimeType = MIME_BY_EXT[ext];
      if (!mimeType) continue;

      const storageUri = path.join(dirPath, file);
      const outputDir = path.join(OUTPUT_DIR, documentType, path.parse(file).name);

      try {
        const outcome = await parseDocument({ storageUri, mimeType, outputDir });
        if (!outcome.ok) {
          throw new Error(`[${outcome.kind}] ${outcome.reason}`);
        }
        const parsed = outcome.document;
        const overlayPaths = await renderDebugOverlays(parsed, outputDir);

        const blockCounts: Record<string, number> = {};
        for (const block of parsed.blocks) {
          blockCounts[block.type] = (blockCounts[block.type] ?? 0) + 1;
        }
        const tableIds = new Set(parsed.blocks.map((b) => b.tableId).filter(Boolean));

        reports.push({
          documentType,
          file,
          pages: parsed.pages.length,
          pageStatuses: parsed.pages.map((p) => `${p.pageNumber}:${p.status}`),
          unprocessedReasons: parsed.pages
            .filter((p) => p.unprocessedReason)
            .map((p) => `p${p.pageNumber}: ${p.unprocessedReason}`),
          blockCounts,
          tableRegionsFound: tableIds.size,
          overlayPaths,
        });
        console.log(`OK   ${documentType}/${file} — ${parsed.pages.length} page(s), ${parsed.blocks.length} blocks`);
      } catch (err) {
        reports.push({
          documentType,
          file,
          pages: 0,
          pageStatuses: [],
          unprocessedReasons: [],
          blockCounts: {},
          tableRegionsFound: 0,
          overlayPaths: [],
          error: err instanceof Error ? (err.stack ?? err.message) : String(err),
        });
        console.error(`FAIL ${documentType}/${file} — ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  const summaryPath = path.join(OUTPUT_DIR, "summary.json");
  await writeFile(summaryPath, JSON.stringify(reports, null, 2));
  console.log(`\nWrote summary to ${summaryPath}`);
}

run().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
