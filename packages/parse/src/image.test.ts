import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseImage } from "./image.js";

const WIDTH = 900;
const HEIGHT = 500;

/** A phone photo: the pixels lie on their side, and a tag says how to turn them upright. */
async function sidewaysPhoto(byteOrder: "MM" | "II"): Promise<Buffer> {
  const canvas = createCanvas(HEIGHT, WIDTH);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, HEIGHT, WIDTH);
  ctx.translate(0, WIDTH);
  ctx.rotate(-Math.PI / 2);
  ctx.fillStyle = "black";
  ctx.font = "48px Helvetica, Arial, sans-serif";
  ctx.fillText("Invoice number", 60, 90);
  ctx.fillText("Total 279.84", 520, 440);
  const jpeg = await canvas.encode("jpeg", 95);

  const big = byteOrder === "MM";
  const tiff = Buffer.alloc(26);
  const u16 = (value: number, at: number) => (big ? tiff.writeUInt16BE(value, at) : tiff.writeUInt16LE(value, at));
  const u32 = (value: number, at: number) => (big ? tiff.writeUInt32BE(value, at) : tiff.writeUInt32LE(value, at));
  tiff.write(byteOrder, 0, "latin1");
  u16(42, 2);
  u32(8, 4);
  u16(1, 8); // one tag
  u16(0x0112, 10); // orientation
  u16(3, 12);
  u32(1, 14);
  u16(6, 18); // turn a quarter clockwise
  const exif = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 34]), Buffer.from("Exif\0\0", "latin1"), tiff]);
  return Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
}

describe("parseImage", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "image-"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it.each(["MM", "II"] as const)("turns a sideways phone photo upright, with boxes in the right place (%s)", async (byteOrder) => {
    const photo = path.join(dir, `${byteOrder}.jpg`);
    await writeFile(photo, await sidewaysPhoto(byteOrder));
    const { pages, blocks } = await parseImage(photo, path.join(dir, byteOrder));

    expect(pages[0]).toMatchObject({ width: WIDTH, height: HEIGHT });
    const total = blocks.find((b) => b.text?.includes("279.84"));
    // Drawn at the bottom right of the upright page.
    expect(total?.bbox.x).toBeGreaterThan(480);
    expect(total?.bbox.y).toBeGreaterThan(380);
    // The saved page is upright without the tag, so everything that reads it agrees.
    const saved = await loadImage(pages[0]?.imageUri ?? "");
    expect([saved.width, saved.height]).toEqual([WIDTH, HEIGHT]);
  });
});
