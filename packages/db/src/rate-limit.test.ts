import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { authDb } from "./client.js";
import { clearOldLoginData, consumeRateLimit } from "./rate-limit.js";

const prefix = `test:${randomUUID()}`;
afterAll(() => authDb().rateLimit.deleteMany({ where: { key: { startsWith: prefix } } }));

it("clears old counters and sessions, and keeps the ones in use", async () => {
  const [old, recent] = [`${prefix}:old`, `${prefix}:recent`];
  for (const key of [old, recent]) await consumeRateLimit(key, { limit: 5, windowSeconds: 60 });
  await authDb().rateLimit.update({ where: { key: old }, data: { windowStart: new Date(Date.now() - 25 * 3_600_000) } });
  const user = await authDb().user.create({
    data: {
      id: randomUUID(),
      name: "Test",
      email: `${randomUUID()}@example.test`,
      sessions: {
        create: [
          { id: randomUUID(), token: `${prefix}:expired`, expiresAt: new Date(Date.now() - 1_000) },
          { id: randomUUID(), token: `${prefix}:valid`, expiresAt: new Date(Date.now() + 60_000) },
        ],
      },
    },
    include: { sessions: true },
  });
  await clearOldLoginData();
  expect(await authDb().session.findMany({ where: { userId: user.id }, select: { token: true } })).toEqual([{ token: `${prefix}:valid` }]);
  await authDb().user.delete({ where: { id: user.id } });
  expect(await authDb().rateLimit.findMany({ where: { key: { in: [old, recent] } }, select: { key: true } })).toEqual([{ key: recent }]);
});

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
