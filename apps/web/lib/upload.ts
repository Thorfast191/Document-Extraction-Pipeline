/** What a file really is, decided from its bytes. The name and declared type are never trusted. */
export type SniffedFile =
  | { ok: true; mimeType: "application/pdf" | "image/png" | "image/jpeg"; extension: "pdf" | "png" | "jpg" }
  | { ok: false; reason: string };

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_IMAGE_SIDE = 10_000;
export const MAX_IMAGE_PIXELS = 40_000_000;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const UNREADABLE = "This image is damaged or incomplete. Please export it again and retry.";

export function sniffFile(bytes: Buffer): SniffedFile {
  if (bytes.length === 0) return { ok: false, reason: "This file is empty." };
  if (bytes.length > MAX_FILE_BYTES) {
    return { ok: false, reason: `This file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.` };
  }
  if (/^[\uFEFF\s]*%PDF-\d/.test(bytes.subarray(0, 64).toString("utf8"))) {
    return { ok: true, mimeType: "application/pdf", extension: "pdf" };
  }
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return checkSize(pngSize(bytes), { ok: true, mimeType: "image/png", extension: "png" });
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return checkSize(jpegSize(bytes), { ok: true, mimeType: "image/jpeg", extension: "jpg" });
  }
  return { ok: false, reason: "Only PDF, JPG and PNG files can be read." };
}

interface Size {
  width: number;
  height: number;
}

/** Checked before anything decodes the image, so a tiny file cannot expand into gigabytes of memory. */
function checkSize(size: Size | null, accepted: SniffedFile): SniffedFile {
  if (!size || size.width === 0 || size.height === 0) return { ok: false, reason: UNREADABLE };
  if (size.width > MAX_IMAGE_SIDE || size.height > MAX_IMAGE_SIDE || size.width * size.height > MAX_IMAGE_PIXELS) {
    return { ok: false, reason: "This image is too large. Please use one under 40 megapixels." };
  }
  return accepted;
}

function pngSize(b: Buffer): Size | null {
  if (b.length < 24 || b.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

function jpegSize(b: Buffer): Size | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1] ?? 0;
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    // Start-of-frame markers hold the size. C4, C8 and CC are other tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    }
    if (marker === 0xda || marker === 0xd9) return null;
    const length = b.readUInt16BE(i + 2);
    if (length < 2) return null;
    i += 2 + length;
  }
  return null;
}

/** The name is only ever shown back to the user, never used as a path. */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).at(-1) ?? "";
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  return cleaned.slice(0, 200) || "Untitled";
}
