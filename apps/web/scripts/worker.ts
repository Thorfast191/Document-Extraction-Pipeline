import { adminPrisma } from "@dep/db";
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
    select: { id: true, tenantId: true, originalFilename: true },
  });

  for (const doc of pending) {
    console.log(`[worker] processing ${doc.originalFilename} (document=${doc.id} tenant=${doc.tenantId})`);
    try {
      const outcome = await runExtractionPipeline(doc.tenantId, doc.id);
      if (outcome.ok) {
        console.log(`[worker] done document=${doc.id} -> ${outcome.extractionStatus}`);
      } else {
        console.error(`[worker] failed document=${doc.id} [${outcome.kind}] ${outcome.reason}`);
      }
    } catch (err) {
      console.error(`[worker] unhandled error on document=${doc.id}:`, err);
    }
  }

  return pending.length;
}

async function runLoop(): Promise<void> {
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
  processPendingDocuments()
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
