import { withTenant, type PrismaClient } from "@dep/db";

/**
 * Monthly spending limits for the hosted AI model, in US dollars and calendar
 * months (UTC). They are checked before each document, so a limit can be passed
 * by at most the documents being read at that moment.
 */
export interface AiLimits {
  perBusiness: number;
  total: number;
}

export function aiLimits(): AiLimits {
  return { perBusiness: dollars("AI_LIMIT_PER_BUSINESS_USD"), total: dollars("AI_LIMIT_TOTAL_USD") };
}

function dollars(name: string): number {
  const text = process.env[name]?.trim();
  const value = Number(text);
  if (!text || !Number.isFinite(value) || value < 0) throw new Error(`${name} must be a monthly limit in US dollars, such as 20.`);
  return value;
}

export function currentMonth(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/** Called after every model call, not once per document, so a crash halfway cannot lose any spending. */
export async function recordAiCost(tenantId: string, costUsd: number): Promise<void> {
  if (costUsd <= 0) return;
  await withTenant(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO ai_spending (tenant_id, month, cost_usd) VALUES (${tenantId}, ${currentMonth()}, ${costUsd}::numeric)
      ON CONFLICT (tenant_id, month) DO UPDATE SET cost_usd = ai_spending.cost_usd + EXCLUDED.cost_usd`,
  );
}

export async function countAiDocument(tenantId: string): Promise<void> {
  await withTenant(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO ai_spending (tenant_id, month, documents) VALUES (${tenantId}, ${currentMonth()}, 1)
      ON CONFLICT (tenant_id, month) DO UPDATE SET documents = ai_spending.documents + 1`,
  );
}

export type LimitReached = "BUSINESS" | "SYSTEM";

/** `db` must see every company, because the system-wide limit adds them all up. */
export async function limitReached(db: PrismaClient, tenantId: string, limits: AiLimits): Promise<LimitReached | null> {
  const month = currentMonth();
  const [everyone, own, tenant] = await Promise.all([
    db.aiSpending.aggregate({ where: { month }, _sum: { costUsd: true } }),
    db.aiSpending.findUnique({ where: { tenantId_month: { tenantId, month } } }),
    db.tenant.findUnique({ where: { id: tenantId }, select: { aiMonthlyLimitUsd: true } }),
  ]);
  if (Number(own?.costUsd ?? 0) >= Number(tenant?.aiMonthlyLimitUsd ?? limits.perBusiness)) return "BUSINESS";
  if (Number(everyone._sum.costUsd ?? 0) >= limits.total) return "SYSTEM";
  return null;
}

export const PAUSED_TEXT: Record<LimitReached, string> = {
  BUSINESS:
    "Paused: your company has reached its reading limit for this month. This file will be read when the limit is raised, or on the 1st of next month.",
  SYSTEM: "Paused: reading is at its limit for this month. This file is safe, and will be read as soon as there is room.",
};
