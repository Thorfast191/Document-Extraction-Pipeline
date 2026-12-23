import { stat } from "node:fs/promises";
import { parsePdf, TooManyPagesError } from "./pdf.js";
import { parseImage } from "./image.js";
import { parseDocx } from "./docx.js";
import type { ParseFailureKind, ParseInput, ParseOutcome } from "./types.js";

export * from "./types.js";
export { parseDocumentIsolated } from "./isolated.js";

const IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/jpg", "image/png"]);
const DOCX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/**
 * Parses a source file into pages, text/table blocks with bounding boxes,
 * and reading order. Scanned/image-only pages route to OCR internally; if
 * a page truly cannot be grounded (OCR failure, unsupported format), it is
 * marked UNPROCESSED and still surfaced — never silently dropped
 * (CLAUDE.md).
 *
 * Returns a typed outcome rather than throwing (CLAUDE.md: typed results
 * across package boundaries) so corrupt, encrypted, password-protected, and
 * empty uploads fail with a clear admin-facing reason instead of crashing
 * the worker (docs/BUILD-SPEC.md Gate 7).
 */
export async function parseDocument(input: ParseInput): Promise<ParseOutcome> {
  let size: number;
  try {
    size = (await stat(input.storageUri)).size;
  } catch (err) {
    return { ok: false, kind: "CORRUPT", reason: `File could not be read: ${messageOf(err)}` };
  }
  if (size === 0) {
    return { ok: false, kind: "EMPTY_FILE", reason: "File is empty (0 bytes)." };
  }

  try {
    if (input.mimeType === "application/pdf") {
      return { ok: true, document: await parsePdf(input.storageUri, input.outputDir, input.maxPages) };
    }
    if (IMAGE_MIME_TYPES.has(input.mimeType)) {
      return { ok: true, document: await parseImage(input.storageUri, input.outputDir) };
    }
    if (input.mimeType === DOCX_MIME_TYPE) {
      return { ok: true, document: await parseDocx(input.storageUri) };
    }
    return { ok: false, kind: "UNSUPPORTED_TYPE", reason: `Unsupported mime type: ${input.mimeType}` };
  } catch (err) {
    return { ok: false, ...classifyParseError(err) };
  }
}

function classifyParseError(err: unknown): { kind: ParseFailureKind; reason: string } {
  if (err instanceof TooManyPagesError) return { kind: "TOO_MANY_PAGES", reason: err.message };
  const name = err && typeof err === "object" && "name" in err ? String((err as { name: unknown }).name) : "";
  const reason = messageOf(err);

  if (name === "PasswordException") {
    return { kind: "ENCRYPTED", reason: `Password-protected PDF: ${reason}` };
  }
  if (name === "InvalidPDFException") {
    return { kind: "CORRUPT", reason: `Malformed PDF: ${reason}` };
  }
  return { kind: "UNKNOWN", reason };
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
