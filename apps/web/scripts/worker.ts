import { fileURLToPath } from "node:url";
import { assertSafeDatabaseConfig, disconnectAll, withTenant, type Prisma } from "@dep/db";
import { aiSpending, claimDocument, renewClaim, type Claim } from "@dep/db/worker";
import { aiSettings, LlmCallError } from "@dep/extract";
import { deleteKey, documentKey, storageRoot } from "@dep/storage";
import { aiLimits, currentMonth, limitReached, PAUSED_TEXT } from "../lib/ai-budget";
import { logError, logInfo } from "../lib/log";
import { reportStartupFailure } from "../lib/startup";
import { checkAiConfig } from "./hosted-ai";
import { runExtractionPipeline } from "./pipeline.js";

const POLL_INTERVAL_MS = 3_000;
/** How long a document stays taken after a worker crashes. A working one renews its claim well before. */
const LEASE_SECONDS = 180;
const RENEW_INTERVAL_MS = 60_000;
const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MS = [30_000, 180_000];
const PAUSE_CHECK_MS = 60_000;

const GAVE_UP = "This file could not be read after several tries. Try again later, or upload a different copy.";
const MODEL_FAILED = "The reader could not make sense of this file. Try again, or upload a clearer copy.";

/** Reads one document that `claimDocument` handed out. Never throws. */
export async function processClaim(claim: Claim): Promise<"read" | "paused" | "retry" | "failed" | "dropped"> {
  const { id, tenantId, attempts, token } = claim;
  const renewal = setInterval(
    () => void renewClaim(claim, LEASE_SECONDS).catch((err: unknown) => logError("worker.renew", err, { document: id })),
    RENEW_INTERVAL_MS,
  );
  /** Ends the claim. Changes nothing when the document is gone or another worker has it. */
  const release = (data: Prisma.DocumentUpdateManyMutationInput = {}) =>
    withTenant(tenantId, (tx) =>
      tx.document.updateMany({ where: { id, claimToken: token }, data: { ...data, claimToken: null, claimedUntil: null } }),
    );

  try {
    // Every try ended with a crash, so this file is probably what causes it.
    if (attempts > MAX_ATTEMPTS) {
      await release({ status: "FAILED", failureReason: GAVE_UP });
      return "failed";
    }
    const reached = aiSettings().hosted ? limitReached(await aiSpending(tenantId, currentMonth()), aiLimits()) : null;
    if (reached) {
      const nextAttemptAt = new Date(Date.now() + PAUSE_CHECK_MS);
      await release({ status: "PAUSED", failureReason: PAUSED_TEXT[reached], attempts: 0, nextAttemptAt });
      return "paused";
    }
    const outcome = await runExtractionPipeline(tenantId, id, token);
    await release({ attempts: 0, nextAttemptAt: null });
    logInfo("document.processed", { document: id, attempt: String(attempts), result: outcome.ok ? outcome.extractionStatus : outcome.kind });
    return outcome.ok ? "read" : "failed";
  } catch (err) {
    const result = await afterFailure(err).catch((second: unknown) => {
      // The database is probably away. The claim runs out by itself, and the document is tried again.
      logError("worker.release", second, { document: id });
      return "retry" as const;
    });
    // Someone deleted the invoice while it was being read, or another worker has it. The owner needs no alert.
    if (result === "dropped") logInfo("document.dropped", { document: id, error: err instanceof Error ? err.name : "unknown" });
    else logError("worker", err, { document: id, attempt: String(attempts) });
    return result;
  } finally {
    clearInterval(renewal);
  }

  async function afterFailure(err: unknown): Promise<"retry" | "failed" | "dropped"> {
    const permanent = err instanceof LlmCallError && !err.temporary;
    const giveUp = permanent || attempts >= MAX_ATTEMPTS;
    const wait = RETRY_AFTER_MS[attempts - 1] ?? PAUSE_CHECK_MS;
    // Waits for a delete that is still going on, so what it finds afterwards is final.
    const released = await release(
      giveUp
        ? { status: "FAILED", failureReason: permanent ? MODEL_FAILED : GAVE_UP }
        : { status: "UPLOADED", nextAttemptAt: new Date(Date.now() + wait) },
    );
    if (released.count > 0) return giveUp ? "failed" : "retry";

    // Deleted, or taken over. After a delete, page images may have been written once the folder was gone.
    const exists = await withTenant(tenantId, (tx) => tx.document.count({ where: { id } }));
    if (exists === 0) await deleteKey(documentKey(tenantId, id));
    return "dropped";
  }
}

async function main(): Promise<void> {
  try {
    storageRoot();
    checkAiConfig();
    await assertSafeDatabaseConfig("worker");
  } catch (err) {
    reportStartupFailure(err);
    process.exitCode = 1;
    return;
  }

  const once = process.argv.includes("--once");
  // Finishes the document in hand, then stops. If the machine will not wait, the claim runs out
  // and the next worker starts that document again.
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stop.abort());
  logInfo("worker.started", { model: aiSettings().model });

  let processed = 0;
  while (!stop.signal.aborted) {
    const claim = await claimDocument(LEASE_SECONDS).catch((err: unknown) => {
      logError("worker.claim", err);
      if (once) process.exitCode = 1;
      return null;
    });
    if (claim) {
      await processClaim(claim);
      processed++;
    } else if (once) break;
    else await pause(POLL_INTERVAL_MS, stop.signal);
  }
  logInfo("worker.stopped", { processed: String(processed) });
  await disconnectAll();
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });
}

// Only when started as a program, not when a test imports this file.
if (process.argv[1] === fileURLToPath(import.meta.url)) void main();
