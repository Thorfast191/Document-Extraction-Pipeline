export * from "@prisma/client";
export {
  assertSafeDatabaseConfig,
  authDb,
  disconnectAll,
  withTenant,
  type TenantScopedClient,
} from "./client.js";
export { UnsafeDatabaseConfigError } from "./safety.js";
export { clearOldRateLimits, consumeRateLimit, type RateLimitRule } from "./rate-limit.js";
