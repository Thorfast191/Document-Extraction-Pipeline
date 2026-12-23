import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { computeBlockKey } from "./block-key.js";
import { groupIntoLines } from "./layout.js";
import { detectTables } from "./table-detect.js";
import { runOcrOnImageSafe } from "./ocr.js";
import type { ParsedBlock, ParsedDocument, ParsedPage } from "./types.js";

const HEADING_FONT_RATIO = 1.4;
const HEADING_MAX_WORDS = 8;

/**
 * Parses a standalone image (e.g. a photographed/scanned receipt) via OCR.
 * There is no text layer to fall back to — an image is always a single
 * page and always goes through OCR.
 */
export async function parseImage(storageUri: string, outputDir: string): Promise<ParsedDocument> {
  await mkdir(outputDir, { recursive: true });
  const imageUri = path.join(outputDir, `page-1${path.extname(storageUri) || ".jpg"}`);
  await writeFile(imageUri, await upright(await readFile(storageUri)));

  const dimensions = await loadImage(imageUri);

  const ocrOutcome = await runOcrOnImageSafe(imageUri);

  if (!ocrOutcome.ok) {
    const page: ParsedPage = {
      pageNumber: 1,
      width: dimensions.width,
      height: dimensions.height,
      imageUri,
      status: "UNPROCESSED",
      unprocessedReason: `OCR failed: ${ocrOutcome.reason}`,
    };
    return { pages: [page], blocks: [] };
  }

  const lines = groupIntoLines(ocrOutcome.words);
  const blocks: ParsedBlock[] = [];

  const heights = lines.map((l) => l.bbox.height).filter((h) => h > 0);
  const medianHeight = median(heights);
  const tableRegions = detectTables(lines);
  const lineIndexToTable = new Map(
    tableRegions.flatMap((region) =>
      Array.from({ length: region.endLineIndex - region.startLineIndex + 1 }, (_, i) => [
        region.startLineIndex + i,
        region,
      ] as const),
    ),
  );

  lines.forEach((line, lineIndex) => {
    const table = lineIndexToTable.get(lineIndex);
    const wordCount = line.text.split(/\s+/).filter(Boolean).length;
    const isHeading =
      !table && medianHeight > 0 && line.bbox.height >= medianHeight * HEADING_FONT_RATIO && wordCount <= HEADING_MAX_WORDS;

    if (table) {
      line.items.forEach((item, colIndex) => {
        blocks.push({
          blockKey: computeBlockKey({ pageNumber: 1, source: "OCR", bbox: item.bbox, text: item.text }),
          pageNumber: 1,
          type: "TABLE_CELL",
          text: item.text,
          readingOrderIndex: blocks.length,
          bbox: item.bbox,
          source: "OCR",
          tableId: table.tableId,
          rowIndex: lineIndex - table.startLineIndex,
          colIndex,
          ocrConfidence: item.confidence,
        });
      });
      return;
    }

    blocks.push({
      blockKey: computeBlockKey({ pageNumber: 1, source: "OCR", bbox: line.bbox, text: line.text }),
      pageNumber: 1,
      type: isHeading ? "HEADING" : "TEXT",
      text: line.text,
      readingOrderIndex: blocks.length,
      bbox: line.bbox,
      source: "OCR",
      headingLevel: isHeading ? 1 : undefined,
      ocrConfidence: averageConfidence(line.items),
    });
  });

  const page: ParsedPage = {
    pageNumber: 1,
    width: dimensions.width,
    height: dimensions.height,
    imageUri,
    status: "OCR_PARSED",
  };

  return { pages: [page], blocks };
}

/**
 * Phones save a photo lying on its side, with a tag that says how to turn it.
 * The browser and the image library obey that tag, the OCR only sometimes, and
 * then the boxes would point at the wrong place. So the page is saved already
 * turned, without the tag. Files without such tags are kept exactly as they are.
 */
async function upright(bytes: Buffer): Promise<Buffer> {
  if (!bytes.subarray(0, 64 * 1024).includes("Exif\0\0")) return bytes;
  const image = await loadImage(bytes); // turned as the tag says
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext("2d").drawImage(image, 0, 0);
  return canvas.encode("jpeg", 95);
}

function averageConfidence(items: Array<{ confidence?: number }>): number | undefined {
  const confidences = items.map((i) => i.confidence).filter((c): c is number => typeof c === "number");
  if (confidences.length === 0) return undefined;
  return confidences.reduce((a, b) => a + b, 0) / confidences.length;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}
