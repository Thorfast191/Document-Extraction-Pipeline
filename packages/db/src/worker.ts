import { randomUUID } from "node:crypto";
import { withTenant, workerDb } from "./client.js";

/** The work queue. For the worker only: it looks across companies, so the web app must never import it. */
export interface Claim {
  id: string;
  tenantId: string;
  /** Counts this attempt too, so the first one is 1. */
  attempts: number;
  token: string;
}

/** Takes the next document, and holds it for `leaseSeconds`. No other worker gets it in that time. */
export async function claimDocument(leaseSeconds: number): Promise<Claim | null> {
  const token = randomUUID();
  const db = await workerDb();
  const rows = await db.$queryRaw<Array<{ id: string; tenant_id: string; attempts: number }>>`
    SELECT * FROM worker_claim_document(${token}, ${leaseSeconds}::int)`;
  const row = rows[0];
  return row ? { id: row.id, tenantId: row.tenant_id, attempts: row.attempts, token } : null;
}

/** Keeps a claim alive while the work goes on. */
export async function renewClaim(claim: Claim, leaseSeconds: number): Promise<void> {
  await withTenant(claim.tenantId, (tx) =>
    tx.document.updateMany({
      where: { id: claim.id, claimToken: claim.token },
      data: { claimedUntil: new Date(Date.now() + leaseSeconds * 1000) },
    }),
  );
}

export async function aiSpending(
  tenantId: string,
  month: string,
): Promise<{ ownUsd: number; ownLimitUsd: number | null; totalUsd: number }> {
  const db = await workerDb();
  const [row] = await db.$queryRaw<Array<{ own_usd: unknown; own_limit_usd: unknown; total_usd: unknown }>>`
    SELECT * FROM worker_ai_spending(${tenantId}, ${month})`;
  return {
    ownUsd: Number(row?.own_usd ?? 0),
    ownLimitUsd: row?.own_limit_usd == null ? null : Number(row.own_limit_usd),
    totalUsd: Number(row?.total_usd ?? 0),
  };
}

/** For the monitor: is anything waiting that should have been read by now? */
export async function queueHealth(): Promise<{ waiting: number; oldestWaitSeconds: number; failedLastDay: number }> {
  const db = await workerDb();
  const [row] = await db.$queryRaw<Array<{ waiting: number; oldest_wait_seconds: number; failed_last_day: number }>>`
    SELECT * FROM worker_queue_health()`;
  return { waiting: row?.waiting ?? 0, oldestWaitSeconds: row?.oldest_wait_seconds ?? 0, failedLastDay: row?.failed_last_day ?? 0 };
}
