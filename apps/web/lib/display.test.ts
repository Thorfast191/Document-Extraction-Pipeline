import { describe, expect, it } from "vitest";
import { ago, dollars, monthName, partOf } from "./display";

describe("wording", () => {
  it("says how long ago", () => {
    const now = Date.parse("2026-12-23T12:00:00Z");
    const before = (minutes: number) => ago(new Date(now - minutes * 60_000).toISOString(), now);
    expect([before(0), before(1), before(59), before(60), before(24 * 60), before(29 * 24 * 60)]).toEqual([
      "just now",
      "1 minute ago",
      "59 minutes ago",
      "1 hour ago",
      "1 day ago",
      "29 days ago",
    ]);
    expect(before(60 * 24 * 60)).toBe("on 24 October 2026");
    expect(monthName("2026-12")).toBe("December 2026");
  });

  it("never rounds to all or shows a share of nothing", () => {
    expect([partOf(0, 0), partOf(0, 3), partOf(2, 3), partOf(999, 1000), partOf(5, 5)]).toEqual(["–", "0%", "67%", "99%", "100%"]);
  });

  it("shows costs below a cent", () => {
    expect([dollars(0), dollars(0.00213), dollars(0.05), dollars(12.5), dollars(1234)]).toEqual([
      "$0.00",
      "$0.0021",
      "$0.05",
      "$12.50",
      "$1,234.00",
    ]);
  });
});
