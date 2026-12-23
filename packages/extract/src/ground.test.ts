import type { ParsedBlock } from "@dep/parse";
import { describe, expect, it } from "vitest";
import { groundValue } from "./index.js";

const find = (value: string, ...lines: string[]) =>
  groundValue(value, {
    pages: [],
    blocks: lines.map(
      (text, i): ParsedBlock => ({
        blockKey: String(i),
        pageNumber: 1,
        type: "TEXT",
        text,
        readingOrderIndex: i,
        bbox: { x: 0, y: i, width: 1, height: 1 },
        source: "TEXT_LAYER",
      }),
    ),
  }).then((found) => found?.bbox.y ?? null);

describe("groundValue", () => {
  it.each([
    ["0", "Invoice date 03/20/2023"],
    ["10.00", "Total 110.00"],
    ["234.00", "Total 1,234.00"],
    ["10", "Total 10.50"],
    ["1", "Total 1,000"],
    ["1", "Total 1.00.000"],
  ])("does not find %s inside another number (%s)", async (value, line) => expect(await find(value, line)).toBeNull());

  it.each([
    ["100", "Total 100.00"],
    ["279.84", "Total: $279.84"],
    ["279.84", "RM279.84."],
    ["1.00", "1.00kg"],
    ["1.00", "11.00 1.00"],
    ["INV-7", "Invoice inv-7"],
    ["acme  ltd", "ACME Ltd"],
  ])("finds %s in %s", async (value, line) => expect(await find(value, line)).toBe(0));

  it("points at the line that really holds the value", async () => {
    expect(await find("10.00", "Total 110.00", "Tax 10.00")).toBe(1);
  });
});
