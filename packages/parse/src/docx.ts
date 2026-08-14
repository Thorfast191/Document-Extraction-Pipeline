import mammoth from "mammoth";
import type { ParsedDocument, ParsedPage } from "./types.js";

/**
 * DOCX has no fixed page layout without rendering (e.g. via a headless
 * LibreOffice conversion to PDF), which this environment doesn't have
 * available, and there are no DOCX fixtures to validate against. Rather
 * than fabricate bounding boxes, this extracts plain text for visibility
 * but marks the page UNPROCESSED — CLAUDE.md requires every field to have
 * a real page+bbox grounding, and a field the reviewer can't see
 * highlighted in the document is not shippable. This is a known gap, not
 * a silent drop: the extracted text is still returned so it's visible
 * that content exists, just not grounded.
 */
export async function parseDocx(storageUri: string): Promise<ParsedDocument> {
  const result = await mammoth.extractRawText({ path: storageUri });

  const page: ParsedPage = {
    pageNumber: 1,
    width: 0,
    height: 0,
    imageUri: null,
    status: "UNPROCESSED",
    unprocessedReason:
      "DOCX bounding-box grounding is not implemented in this prototype (requires rendering to a fixed page image, e.g. via headless LibreOffice, which is unavailable here). " +
      `Extracted text (ungrounded, ${result.value.length} chars) is available but no fields can be grounded to it.`,
  };

  return { pages: [page], blocks: [] };
}
