import { loadImage, createCanvas } from "@napi-rs/canvas";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { BlockType, ParsedDocument } from "./types.js";

const COLORS: Record<BlockType, string> = {
  TEXT: "#2563eb",
  HEADING: "#9333ea",
  TABLE_CELL: "#16a34a",
  IMAGE: "#ea580c",
};

/**
 * Renders each page's blocks as colored bbox overlays on top of the page
 * image — the Gate 3 debug view required by docs/BUILD-SPEC.md.
 */
export async function renderDebugOverlays(
  parsed: ParsedDocument,
  outputDir: string,
): Promise<string[]> {
  const outputPaths: string[] = [];

  for (const page of parsed.pages) {
    if (!page.imageUri) continue;
    const image = await loadImage(page.imageUri);
    const canvas = createCanvas(image.width, image.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0, image.width, image.height);

    const pageBlocks = parsed.blocks.filter((b) => b.pageNumber === page.pageNumber);
    ctx.lineWidth = 2;

    for (const block of pageBlocks) {
      ctx.strokeStyle = COLORS[block.type] ?? "#666666";
      ctx.strokeRect(block.bbox.x, block.bbox.y, block.bbox.width, block.bbox.height);
    }

    const overlayPath = path.join(outputDir, `overlay-page-${page.pageNumber}.png`);
    await writeFile(overlayPath, canvas.toBuffer("image/png"));
    outputPaths.push(overlayPath);
  }

  return outputPaths;
}
