import { authDb } from "./client.js";

export interface RateLimitRule {
  limit: number;
  windowSeconds: number;
}

const KEEP_HOURS = 24;

/** Removes sessions that have run out, and counters nobody has touched for a day. No rule looks back that far. */
export async function clearOldLoginData(): Promise<void> {
  await authDb().$executeRaw`DELETE FROM rate_limits WHERE window_start < now() - make_interval(hours => ${KEEP_HOURS}::int)`;
  await authDb().session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
}

/**
 * Counts one attempt against `key` and reports whether it is still within the
 * limit. One atomic statement, so concurrent requests on several web processes
 * cannot slip past it.
 */
export async function consumeRateLimit(
  key: string,
  rule: RateLimitRule,
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const rows = await authDb().$queryRaw<Array<{ count: number; retry_after: number }>>`
    INSERT INTO rate_limits (key, window_start, count) VALUES (${key}, now(), 1)
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN rate_limits.window_start <= now() - make_interval(secs => ${rule.windowSeconds}::int)
                   THEN 1 ELSE rate_limits.count + 1 END,
      window_start = CASE WHEN rate_limits.window_start <= now() - make_interval(secs => ${rule.windowSeconds}::int)
                   THEN now() ELSE rate_limits.window_start END
    RETURNING count,
      LEAST(${rule.windowSeconds}::int, GREATEST(1, CEIL(EXTRACT(EPOCH FROM
        window_start + make_interval(secs => ${rule.windowSeconds}::int) - now()))))::int AS retry_after`;
  const row = rows[0];
  if (!row) return { allowed: false, retryAfterSeconds: rule.windowSeconds };
  return { allowed: row.count <= rule.limit, retryAfterSeconds: row.retry_after };
}
