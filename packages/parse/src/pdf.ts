import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, type Canvas, type SKRSContext2D } from "@napi-rs/canvas";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { computeBlockKey } from "./block-key.js";
import { groupIntoLines, type PositionedItem } from "./layout.js";
import { detectTables } from "./table-detect.js";
import { runOcrOnImageSafe } from "./ocr.js";
import type { ParsedBlock, ParsedDocument, ParsedPage } from "./types.js";

const RENDER_SCALE = 2;
/** A page can claim to be many metres wide. Rendering is scaled down to stay within this. */
const MAX_RENDER_PIXELS = 25_000_000;
const MIN_TEXT_LEN_FOR_TEXT_LAYER = 5;
const HEADING_FONT_RATIO = 1.4;
const HEADING_MAX_WORDS = 8;

interface NodeCanvasAndContext {
  canvas: Canvas;
  context: SKRSContext2D;
}

class NodeCanvasFactory {
  create(width: number, height: number): NodeCanvasAndContext {
    const canvas = createCanvas(width, height);
    const context = canvas.getContext("2d");
    return { canvas, context };
  }
  reset(canvasAndContext: NodeCanvasAndContext, width: number, height: number) {
    canvasAndContext.canvas.width = width;
    canvasAndContext.canvas.height = height;
  }
  destroy(canvasAndContext: Partial<NodeCanvasAndContext>) {
    canvasAndContext.canvas = undefined;
    canvasAndContext.context = undefined;
  }
}

export class TooManyPagesError extends Error {
  constructor(pages: number, max: number) {
    super(`Document has ${pages} pages; the limit is ${max}.`);
    this.name = "TooManyPagesError";
  }
}

export async function parsePdf(
  storageUri: string,
  outputDir: string,
  maxPages = Number.POSITIVE_INFINITY,
): Promise<ParsedDocument> {
  await mkdir(outputDir, { recursive: true });
  const data = new Uint8Array(await readFile(storageUri));

  const loadingTask = pdfjsLib.getDocument({
    data,
    canvasFactory: new NodeCanvasFactory(),
    disableFontFace: true,
    // Never build code from the contents of an uploaded file.
    isEvalSupported: false,
    standardFontDataUrl: standardFontDataUrl(),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  const pdf = await loadingTask.promise;
  if (pdf.numPages > maxPages) throw new TooManyPagesError(pdf.numPages, maxPages);

  const pages: ParsedPage[] = [];
  const blocks: ParsedBlock[] = [];

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const full = page.getViewport({ scale: 1 });
    const scale = Math.min(RENDER_SCALE, Math.sqrt(MAX_RENDER_PIXELS / (full.width * full.height)));
    const viewport = page.getViewport({ scale });

    const factory = new NodeCanvasFactory();
    const canvasAndContext = factory.create(viewport.width, viewport.height);
    await page.render({
      canvasContext: canvasAndContext.context,
      viewport,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).promise;

    const imageUri = path.join(outputDir, `page-${pageNumber}.png`);
    await writeFile(imageUri, canvasAndContext.canvas.toBuffer("image/png"));

    const textContent = await page.getTextContent();
    const items: PositionedItem[] = [];

    for (const raw of textContent.items) {
      const item = raw as {
        str?: string;
        transform: number[];
        width: number;
        height: number;
      };
      if (!item.str || item.str.trim().length === 0) continue;

      const combined = pdfjsLib.Util.transform(viewport.transform, item.transform);
      const heightPx = Math.hypot(combined[2], combined[3]) || Math.abs(combined[3]) || item.height;
      // item.width (like item.height) from pdfjs's getTextContent() is
      // already in final PDF-point space, not raw glyph-space — it only
      // needs the viewport's own scale applied, not the combined
      // viewport+font-transform scale. Using the combined scale here
      // silently produced widths several page-widths wide (e.g. 7265px on
      // a 1190px page) — confirmed empirically against AzureInterior.pdf.
      const widthPx = item.width * viewport.scale;
      const x = combined[4];
      const y = combined[5] - heightPx;

      items.push({
        text: item.str,
        bbox: { x, y, width: widthPx, height: heightPx },
      });
    }

    const totalTextLength = items.reduce((sum, i) => sum + i.text.length, 0);
    const isImageOnlyPage = totalTextLength < MIN_TEXT_LEN_FOR_TEXT_LAYER;

    if (isImageOnlyPage) {
      const ocrOutcome = await runOcrOnImageSafe(imageUri);

      if (!ocrOutcome.ok) {
        pages.push({
          pageNumber,
          width: viewport.width,
          height: viewport.height,
          imageUri,
          status: "UNPROCESSED",
          unprocessedReason: `Page has no extractable text layer and OCR failed: ${ocrOutcome.reason}`,
        });
        continue;
      }

      const lines = groupIntoLines(ocrOutcome.words);
      pushLineBlocks(blocks, lines, pageNumber, "OCR");
      pages.push({
        pageNumber,
        width: viewport.width,
        height: viewport.height,
        imageUri,
        status: "OCR_PARSED",
      });
      continue;
    }

    const lines = groupIntoLines(items);
    pushLineBlocks(blocks, lines, pageNumber, "TEXT_LAYER");
    pages.push({
      pageNumber,
      width: viewport.width,
      height: viewport.height,
      imageUri,
      status: "PARSED",
    });
  }

  return { pages, blocks };
}

function pushLineBlocks(
  blocks: ParsedBlock[],
  lines: ReturnType<typeof groupIntoLines>,
  pageNumber: number,
  source: "TEXT_LAYER" | "OCR",
) {
  if (lines.length === 0) return;

  const heights = lines.map((l) => l.bbox.height).filter((h) => h > 0);
  const medianHeight = median(heights);

  const tableRegions = detectTables(lines);
  const lineIndexToTable = new Map<number, { tableId: string; colIndex: number }>();
  for (const region of tableRegions) {
    for (let li = region.startLineIndex; li <= region.endLineIndex; li++) {
      lineIndexToTable.set(li, { tableId: region.tableId, colIndex: -1 });
    }
  }

  let readingOrderIndex = blocks.filter((b) => b.pageNumber === pageNumber).length;

  lines.forEach((line, lineIndex) => {
    const tableInfo = lineIndexToTable.get(lineIndex);
    const wordCount = line.text.split(/\s+/).filter(Boolean).length;
    const isHeading =
      !tableInfo &&
      medianHeight > 0 &&
      line.bbox.height >= medianHeight * HEADING_FONT_RATIO &&
      wordCount <= HEADING_MAX_WORDS;

    if (tableInfo) {
      const region = tableRegions.find((r) => r.tableId === tableInfo.tableId)!;
      line.items.forEach((item, colIndex) => {
        const blockKey = computeBlockKey({
          pageNumber,
          source,
          bbox: item.bbox,
          text: item.text,
        });
        blocks.push({
          blockKey,
          pageNumber,
          type: "TABLE_CELL",
          text: item.text,
          readingOrderIndex: readingOrderIndex++,
          bbox: item.bbox,
          source,
          tableId: region.tableId,
          rowIndex: lineIndex - region.startLineIndex,
          colIndex,
          ocrConfidence: item.confidence,
        });
      });
      return;
    }

    const blockKey = computeBlockKey({
      pageNumber,
      source,
      bbox: line.bbox,
      text: line.text,
    });
    blocks.push({
      blockKey,
      pageNumber,
      type: isHeading ? "HEADING" : "TEXT",
      text: line.text,
      readingOrderIndex: readingOrderIndex++,
      bbox: line.bbox,
      source,
      headingLevel: isHeading ? 1 : undefined,
      ocrConfidence: averageConfidence(line.items),
    });
  });
}

function averageConfidence(items: PositionedItem[]): number | undefined {
  const confidences = items.map((i) => i.confidence).filter((c): c is number => typeof c === "number");
  if (confidences.length === 0) return undefined;
  return confidences.reduce((a, b) => a + b, 0) / confidences.length;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? ((sorted[mid - 1]! + sorted[mid]!) / 2) : sorted[mid]!;
}

/**
 * pdfjs-dist's Node font loader expects a plain filesystem path here, not a
 * file:// URL — passing a URL causes it to silently fail to load standard
 * (non-embedded) fonts, which doesn't affect text-position extraction but
 * does leave those glyphs unrendered in the rasterized debug overlay image.
 */
function standardFontDataUrl(): string {
  const srcDir = path.dirname(fileURLToPath(import.meta.url));
  return path.join(srcDir, "..", "node_modules", "pdfjs-dist", "standard_fonts") + path.sep;
}
