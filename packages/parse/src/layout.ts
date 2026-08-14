import type { BoundingBox } from "./types.js";

export interface PositionedItem {
  text: string;
  bbox: BoundingBox;
  /** OCR-sourced items only — Tesseract's own word confidence, 0-100. */
  confidence?: number;
}

export interface Line {
  text: string;
  bbox: BoundingBox;
  items: PositionedItem[];
}

/**
 * Groups positioned items (PDF text runs or OCR words) into lines using
 * vertical-center overlap, then sorts lines top-to-bottom and items within
 * a line left-to-right. This is line-level grouping, not full paragraph
 * merging — a deliberate Phase 3 scope choice, since fields typically
 * ground to a single line (docs/PLAN.md).
 */
export function groupIntoLines(items: PositionedItem[]): Line[] {
  const sorted = [...items].sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
  const lines: Line[] = [];

  for (const item of sorted) {
    const itemCenterY = item.bbox.y + item.bbox.height / 2;
    const line = lines.find((l) => {
      const lineCenterY = l.bbox.y + l.bbox.height / 2;
      const tolerance = Math.max(l.bbox.height, item.bbox.height) * 0.5;
      return Math.abs(lineCenterY - itemCenterY) <= tolerance;
    });

    if (line) {
      line.items.push(item);
      line.bbox = mergeBBox(line.bbox, item.bbox);
    } else {
      lines.push({ text: "", bbox: { ...item.bbox }, items: [item] });
    }
  }

  for (const line of lines) {
    line.items.sort((a, b) => a.bbox.x - b.bbox.x);
    line.text = line.items
      .map((i) => i.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  return lines.sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
}

function mergeBBox(a: BoundingBox, b: BoundingBox): BoundingBox {
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.width, b.x + b.width);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
