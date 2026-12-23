import { assertSafeDatabaseConfig, clearOldRateLimits, UnsafeDatabaseConfigError } from "@dep/db";
import { storageRoot } from "@dep/storage";
import { appUrl, authSecret } from "./env";
import { logError } from "./log";

/** Prints our own messages, which never contain a secret. Anything else is logged without its message. */
export function reportStartupFailure(err: unknown): void {
  const ours = err instanceof UnsafeDatabaseConfigError || (err instanceof Error && err.constructor === Error);
  if (ours) console.error(`Refusing to start: ${err.message}`);
  else logError("startup", err);
}

/** Stops the server before it takes a single request if its settings are missing or unsafe. */
export async function checkStartup(): Promise<void> {
  try {
    appUrl();
    authSecret();
    storageRoot();
    await assertSafeDatabaseConfig();
  } catch (err) {
    reportStartupFailure(err);
    process.exit(1);
  }
  const cleanUp = () => void clearOldRateLimits().catch((err: unknown) => logError("rate-limits.clear", err));
  cleanUp();
  setInterval(cleanUp, 3_600_000).unref();
}
