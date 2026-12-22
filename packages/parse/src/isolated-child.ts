import { parseDocument } from "./index.js";
import type { ParseInput } from "./types.js";

// Started only by parseDocumentIsolated.
process.once("message", (input: ParseInput) => {
  void parseDocument(input).then((outcome) => process.send?.(outcome));
});
