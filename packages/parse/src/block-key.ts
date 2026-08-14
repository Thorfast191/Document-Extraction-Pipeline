import { createHash } from "node:crypto";
import type { BoundingBox } from "./types.js";

/**
 * Deterministic block id, stable across reprocessing of the same file
 * (CLAUDE.md). Bbox coordinates are rounded before hashing so that
 * sub-pixel floating point jitter between otherwise-identical render runs
 * can never change the id.
 */
export function computeBlockKey(params: {
  pageNumber: number;
  source: string;
  bbox: BoundingBox;
  text: string | null;
}): string {
  const round = (n: number) => Math.round(n);
  const parts = [
    params.pageNumber,
    params.source,
    round(params.bbox.x),
    round(params.bbox.y),
    round(params.bbox.width),
    round(params.bbox.height),
    (params.text ?? "").trim(),
  ];
  return createHash("sha1").update(parts.join("|")).digest("hex").slice(0, 24);
}
