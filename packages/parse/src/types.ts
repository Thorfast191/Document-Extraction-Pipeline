export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type BlockType = "TEXT" | "HEADING" | "TABLE_CELL" | "IMAGE";

export type BlockSource = "TEXT_LAYER" | "OCR";

export interface ParsedBlock {
  /** Deterministic, stable across reprocessing of the same file — see CLAUDE.md. */
  blockKey: string;
  pageNumber: number;
  type: BlockType;
  text: string | null;
  readingOrderIndex: number;
  bbox: BoundingBox;
  source: BlockSource;
  /** Set only for HEADING blocks; 1 is the largest/most prominent. */
  headingLevel?: number;
  /** Set only for TABLE_CELL blocks — which table region this cell belongs to. */
  tableId?: string;
  rowIndex?: number;
  colIndex?: number;
  /** Set only for OCR-sourced blocks — Tesseract's own confidence, 0-100. */
  ocrConfidence?: number;
}

export type PageStatus = "PARSED" | "OCR_PARSED" | "UNPROCESSED";

export interface ParsedPage {
  pageNumber: number;
  width: number;
  height: number;
  /** Path to the rasterized page image (PDF) or the original image (receipts). */
  imageUri: string | null;
  status: PageStatus;
  /** Set when status is UNPROCESSED — CLAUDE.md: never drop content silently. */
  unprocessedReason?: string;
}

export interface ParsedDocument {
  pages: ParsedPage[];
  blocks: ParsedBlock[];
}

export interface ParseInput {
  storageUri: string;
  mimeType: string;
  /** Directory to write rasterized page images into. */
  outputDir: string;
  /** Longer documents are refused before any page is read. */
  maxPages?: number;
}

/**
 * Gate 7 (docs/BUILD-SPEC.md): corrupt, encrypted, password-protected, and
 * empty files must fail with a clear admin-facing message, not crash the
 * worker. `UNKNOWN` covers parser-library errors that don't match a
 * recognized signature — still a clean failure, just not classified.
 */
export type ParseFailureKind = "EMPTY_FILE" | "ENCRYPTED" | "CORRUPT" | "UNSUPPORTED_TYPE" | "TOO_MANY_PAGES" | "TIMEOUT" | "UNKNOWN";

export type ParseOutcome =
  | { ok: true; document: ParsedDocument }
  | { ok: false; kind: ParseFailureKind; reason: string };
