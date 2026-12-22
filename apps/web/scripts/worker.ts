import { fileURLToPath } from "node:url";
import { adminPrisma } from "@dep/db/admin";
import { assertSafeDatabaseConfig, withTenant } from "@dep/db";
import { aiSettings } from "@dep/extract";
import { aiLimits, limitReached, PAUSED_TEXT } from "../lib/ai-budget";
import { logError, logInfo } from "../lib/log";
import { checkAiConfig } from "./hosted-ai";
import { runExtractionPipeline } from "./pipeline.js";

const POLL_INTERVAL_MS = 5000;

/**
 * The `pnpm worker` process (CLAUDE.md). No real job queue exists yet
 * (no Redis/BullMQ dependency has been justified for this prototype's
 * scale) — this polls for UPLOADED documents across all tenants and
 * processes them one at a time via the admin (table-owner) connection,
 * matching the seed script's precedent for tenant-crossing setup/ops code.
 * `withTenant` inside runExtractionPipeline still scopes every actual read/
 * write through RLS.
 */
export async function processPendingDocuments(): Promise<number> {
  const pending = await adminPrisma.document.findMany({
    where: { status: { in: ["UPLOADED", "PAUSED"] } },
    orderBy: { uploadedAt: "asc" },
    select: { id: true, tenantId: true },
  });

  let processed = 0;
  for (const document of pending) {
    if (await processDocument(document)) processed++;
  }
  return processed;
}

/** Reads one waiting document, or pauses it when a spending limit is reached. Returns whether it was read. */
export async function processDocument({ id, tenantId }: { id: string; tenantId: string }): Promise<boolean> {
  try {
    const reached = aiSettings().hosted ? await limitReached(adminPrisma, tenantId, aiLimits()) : null;
    if (reached) {
      await withTenant(tenantId, (tx) =>
        tx.document.updateMany({
          where: { id, status: { in: ["UPLOADED", "PAUSED"] } },
          data: { status: "PAUSED", failureReason: PAUSED_TEXT[reached] },
        }),
      );
      return false;
    }
    const outcome = await runExtractionPipeline(tenantId, id);
    logInfo("document.processed", { document: id, result: outcome.ok ? outcome.extractionStatus : outcome.kind });
  } catch (err) {
    logError("worker", err, { document: id });
    // Never leave a document looking busy for ever.
    await withTenant(tenantId, (tx) =>
      tx.document.updateMany({
        where: { id },
        data: { status: "FAILED", failureReason: "Something went wrong while reading this file. Please try again later." },
      }),
    );
  }
  return true;
}

async function runLoop(): Promise<void> {
  checkAiConfig();
  await assertSafeDatabaseConfig();
  console.log(`[worker] polling every ${POLL_INTERVAL_MS}ms (Ctrl+C to stop)`);
  let stopped = false;
  process.on("SIGINT", () => {
    stopped = true;
  });

  while (!stopped) {
    await processPendingDocuments();
    await sleep(POLL_INTERVAL_MS);
  }
  await adminPrisma.$disconnect();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runOnce(): Promise<void> {
  checkAiConfig();
  await assertSafeDatabaseConfig();
  console.log(`[worker] processed ${await processPendingDocuments()} document(s)`);
  await adminPrisma.$disconnect();
}

// Only when started as a program, not when a test imports this file.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  (process.argv.includes("--once") ? runOnce() : runLoop()).catch((err: unknown) => {
    logError("worker.start", err);
    console.error(err instanceof Error ? err.message : "The worker stopped.");
    process.exit(1);
  });
}
