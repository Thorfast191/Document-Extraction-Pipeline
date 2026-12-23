import { describe, expect, it } from "vitest";
import { compareRows, compareValue, possibleDays } from "./compare.js";

const money = { key: "total_amount", type: "CURRENCY" };
const count = { key: "quantity", type: "NUMBER" };
const date = { key: "invoice_date", type: "DATE" };
const name = { key: "vendor_name", type: "STRING" };
const number = { key: "invoice_number", type: "STRING" };

// The examples of docs/COMPARISON-RULES.md, and a few more.
describe("compareValue", () => {
  it.each([
    [money, "1,234.50", "$1234.5", "right"],
    [money, "1.234,50", "1,234.50", "right"],
    [money, "Tk. 500.00", "500", "right"],
    [count, "1.00", "1.00 kg", "right"],
    [money, "100.00", "100.01", "wrong"],
    [money, "5.00", "-5.00", "wrong"],
    [money, "1,000.00", "1.00", "wrong"],
    [money, "100.00", "see page 2", "wrong"],
    [date, "2026-01-20", "20/01/2026", "right"],
    [date, "2026-01-20", "Jan 20, 2026", "right"],
    [date, "2026-01-20", "20. Januar 2026", "right"],
    [date, "2026-04-03", "03/04/2026", "right"],
    [date, "2026-04-03", "04/03/2026", "right"],
    [date, "2026-04-03", "03.04.2026", "right"],
    [date, "2026-03-04", "03.04.2026", "wrong"],
    [date, "2026-01-20", "21/01/2026", "wrong"],
    [date, "2026-01-20", "soon", "wrong"],
    [name, "Acme, Inc.", "ACME  Inc", "right"],
    [name, "Acme", "Acme Ltd", "wrong"],
    [number, "INV-7", "inv-7", "right"],
    [number, "7", "# 7", "right"],
    [number, "INV-7", "INV7", "wrong"],
    [money, "5.00", null, "missed"],
    [money, "5.00", " ", "missed"],
    [money, null, "5.00", "invented"],
    [money, null, "", "blank"],
  ] as const)("%o: typed %j, read %j: %s", (field, truth, read, verdict) => expect(compareValue(field, truth, read)).toBe(verdict));
});

describe("possibleDays", () => {
  it.each([
    ["2026-01-20", ["2026-01-20"]],
    ["03/20/2023", ["2023-03-20"]],
    ["03/04/2023", ["2023-04-03", "2023-03-04"]],
    ["20-Jan-26", ["2026-01-20"]],
    ["1er février 2026", ["2026-02-01"]],
    ["3 maart 2026", ["2026-03-03"]],
    ["15 de mayo de 2026", ["2026-05-15"]],
    ["Tuesday, January 20th, 2026 10:30", ["2026-01-20"]],
    ["31/02/2026", []],
    ["", []],
  ])("%j can mean %j", (text, days) => expect(possibleDays(text)).toEqual(days));
});

describe("compareRows", () => {
  const fields = [{ key: "description", type: "STRING" }, { key: "amount", type: "CURRENCY" }];
  const row = (description: string, amount: string) => ({ description, amount });
  const [a, b, c] = [row("Desk", "10.00"), row("Chair", "20.00"), row("Lamp", "30.00")];

  it("accepts identical lines", () => expect(compareRows(fields, [a, b], [a, b]).lines).toEqual(["right", "right"]));
  it("blames only the missing line, not the ones after it", () =>
    expect(compareRows(fields, [a, b, c], [a, c]).lines).toEqual(["right", "missed", "right"]));
  it("blames only the invented line", () =>
    expect(compareRows(fields, [a, c], [a, b, c]).lines).toEqual(["right", "invented", "right"]));
  it("counts a line with one wrong value as wrong, and its other values as right", () => {
    const result = compareRows(fields, [a], [row("Desk", "11.00")]);
    expect(result.lines).toEqual(["wrong"]);
    expect(result.cells.map((cell) => cell.verdict)).toEqual(["right", "wrong"]);
  });
  it("handles no lines at all", () => expect(compareRows(fields, [], []).lines).toEqual([]));
  it("does not pair lines that have nothing in common", () =>
    expect(compareRows(fields, [a], [b]).lines.sort()).toEqual(["invented", "missed"]));
});
