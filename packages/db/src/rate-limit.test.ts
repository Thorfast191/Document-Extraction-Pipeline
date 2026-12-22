import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { authDb } from "./client.js";
import { consumeRateLimit } from "./rate-limit.js";

const prefix = `test:${randomUUID()}`;
afterAll(() => authDb().rateLimit.deleteMany({ where: { key: { startsWith: prefix } } }));

describe("consumeRateLimit", () => {
  it("allows exactly the limit even when requests arrive together", async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, () => consumeRateLimit(`${prefix}:a`, { limit: 5, windowSeconds: 60 })),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    expect(results.every((r) => r.retryAfterSeconds > 0 && r.retryAfterSeconds <= 60)).toBe(true);
  });

  it("starts again after the window and keeps keys separate", async () => {
    const key = `${prefix}:b`;
    const rule = { limit: 1, windowSeconds: 60 };
    expect((await consumeRateLimit(key, rule)).allowed).toBe(true);
    expect((await consumeRateLimit(key, rule)).allowed).toBe(false);
    expect((await consumeRateLimit(`${prefix}:c`, rule)).allowed).toBe(true);
    await authDb().rateLimit.update({ where: { key }, data: { windowStart: new Date(Date.now() - 61_000) } });
    expect((await consumeRateLimit(key, rule)).allowed).toBe(true);
  });
});
