import { createCanvas } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { cleanFileName, MAX_FILE_BYTES, sniffFile } from "./upload";

const canvas = createCanvas(30, 20);
const png = canvas.toBuffer("image/png");
const jpg = canvas.toBuffer("image/jpeg");

describe("sniffFile", () => {
  it("recognises files by content", () => {
    expect(sniffFile(png)).toMatchObject({ ok: true, mimeType: "image/png" });
    expect(sniffFile(jpg)).toMatchObject({ ok: true, mimeType: "image/jpeg" });
    expect(sniffFile(Buffer.from("%PDF-1.7\n..."))).toMatchObject({ ok: true, mimeType: "application/pdf" });
    expect(sniffFile(Buffer.from("\uFEFF\r\n%PDF-1.4"))).toMatchObject({ ok: true });
  });

  it.each([
    ["an empty file", Buffer.alloc(0)],
    ["a web page", Buffer.from("<html><script>alert(1)</script>")],
    ["a PDF header hidden in a script", Buffer.from("alert(1)//%PDF-1.4")],
    ["a Word file", Buffer.from("PK\u0003\u0004")],
    ["an SVG", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")],
    ["a cut-off PNG", png.subarray(0, 20)],
    ["a cut-off JPG", jpg.subarray(0, 12)],
  ])("refuses %s", (_name, bytes) => {
    expect(sniffFile(bytes).ok).toBe(false);
  });

  it("refuses an image that would expand into gigabytes, without decoding it", () => {
    const bomb = Buffer.from(png);
    bomb.writeUInt32BE(60_000, 16);
    bomb.writeUInt32BE(60_000, 20);
    expect(sniffFile(bomb)).toMatchObject({ ok: false, reason: expect.stringContaining("too large") });
  });

  it("refuses a file over the size limit", () => {
    expect(sniffFile(Buffer.alloc(MAX_FILE_BYTES + 1, "%PDF-1.4")).ok).toBe(false);
  });
});

describe("cleanFileName", () => {
  it.each([
    ["../../etc/passwd", "passwd"],
    ["C:\\Users\\me\\inv.pdf", "inv.pdf"],
    ["a\u0000b\r\n.pdf", "ab.pdf"],
    ["invoice\u202efdp.exe", "invoicefdp.exe"],
    ["", "Untitled"],
    ["Fattura però №5.pdf", "Fattura però №5.pdf"],
  ])("%j becomes %j", (input, expected) => {
    expect(cleanFileName(input)).toBe(expected);
  });
});
