import { adminPrisma } from "@dep/db/admin";
import { assertSafeDatabaseConfig, withTenant } from "@dep/db";
import { logError, logInfo } from "../lib/log";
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
    where: { status: "UPLOADED" },
    orderBy: { uploadedAt: "asc" },
    select: { id: true, tenantId: true },
  });

  for (const { id, tenantId } of pending) {
    try {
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
  }

  return pending.length;
}

async function runLoop(): Promise<void> {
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

if (process.argv.includes("--once")) {
  assertSafeDatabaseConfig()
    .then(processPendingDocuments)
    .then((count) => {
      console.log(`[worker] processed ${count} document(s)`);
      return adminPrisma.$disconnect();
    })
    .catch((err: unknown) => {
      console.error(err);
      process.exit(1);
    });
} else {
  runLoop().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
