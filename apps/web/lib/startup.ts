import { assertSafeDatabaseConfig, UnsafeDatabaseConfigError } from "@dep/db";
import { storageRoot } from "@dep/storage";
import { appUrl, authSecret } from "./env";
import { logError } from "./log";

/** Stops the server before it takes a single request if its settings are missing or unsafe. */
export async function checkStartup(): Promise<void> {
  try {
    appUrl();
    authSecret();
    storageRoot();
    await assertSafeDatabaseConfig();
  } catch (err) {
    // These messages are ours and never contain a secret. Anything else is logged without its message.
    const ours = err instanceof UnsafeDatabaseConfigError || (err instanceof Error && err.constructor === Error);
    if (ours) console.error(`Refusing to start: ${err.message}`);
    else logError("startup", err);
    process.exit(1);
  }
}
