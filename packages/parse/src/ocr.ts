import { createRequire } from "node:module";
import path from "node:path";
import { createWorker } from "tesseract.js";
import type { PositionedItem } from "./layout.js";

const LANGUAGE_DIR = path.join(
  path.dirname(createRequire(import.meta.url).resolve("@tesseract.js-data/eng/package.json")),
  "4.0.0_best_int",
);

export interface OcrResult {
  words: PositionedItem[];
}

export type OcrOutcome = { ok: true; words: PositionedItem[] } | { ok: false; reason: string };

/** Same as runOcrOnImage, but never throws — failures are returned, not thrown. */
export async function runOcrOnImageSafe(imagePath: string): Promise<OcrOutcome> {
  try {
    const result = await runOcrOnImage(imagePath);
    return { ok: true, words: result.words };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Runs Tesseract OCR on a rasterized page/receipt image and returns
 * word-level bounding boxes with confidence. Used both for scanned/
 * image-only PDF pages and for receipt JPGs, which have no text layer at
 * all (CLAUDE.md: scanned pages route to OCR, never silently dropped).
 */
export async function runOcrOnImage(imagePath: string): Promise<OcrResult> {
  // The language file ships with the app. The library would otherwise download
  // it from a public server the first time it is used.
  const worker = await createWorker("eng", 1, { langPath: LANGUAGE_DIR, cacheMethod: "none" });
  try {
    const { data } = await worker.recognize(imagePath, {}, { blocks: true });
    const words: PositionedItem[] = [];

    const blocks = data.blocks ?? [];
    for (const block of blocks) {
      for (const paragraph of block.paragraphs ?? []) {
        for (const line of paragraph.lines ?? []) {
          for (const word of line.words ?? []) {
            if (!word.text || word.text.trim().length === 0) continue;
            const bbox = word.bbox;
            words.push({
              text: word.text,
              bbox: {
                x: bbox.x0,
                y: bbox.y0,
                width: bbox.x1 - bbox.x0,
                height: bbox.y1 - bbox.y0,
              },
              confidence: word.confidence,
            });
          }
        }
      }
    }

    return { words };
  } finally {
    await worker.terminate();
  }
}
