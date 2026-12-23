import { readFile } from "node:fs/promises";
import path from "node:path";
import { authDb, withTenant } from "@dep/db";
import { recordAudit } from "@dep/review";
import { aiLimits, currentMonth, type AiLimits } from "./ai-budget";
import { createCompany } from "./company";
import { ApiError } from "./http";
import { createInvitation, normalizeEmail } from "./team";

/**
 * What the people who run the service can see and do: counts, costs and
 * limits per company. The database gives this side no invoice data at all, so
 * nothing here can show what is on an invoice.
 */

export interface CompanyUsage {
  /** Everything this company has now. */
  invoices: number;
  inReview: number;
  paused: number;
  failed: number;
  lastAddedAt: string | null;
  /** This month. */
  added: number;
  approved: number;
  approvedUnchanged: number;
  aiDocuments: number;
  aiCostUsd: number;
}

export interface CompanyRow extends CompanyUsage {
  id: string;
  name: string;
  createdAt: string;
  people: number;
  owners: string[];
  /** Email of the first owner, until they join. */
  invited: string | null;
  /** This company's own monthly limit. Null means the normal one. */
  ownLimitUsd: number | null;
}

export interface AdminOverview {
  month: string;
  companies: CompanyRow[];
  /** Includes companies that were deleted this month. */
  aiCostUsd: number;
  limits: AiLimits | null;
}

interface UsageRow {
  tenant_id: string;
  invoices: number;
  added: number;
  in_review: number;
  paused: number;
  failed: number;
  approved: number;
  approved_unchanged: number;
  last_added_at: Date | null;
  ai_documents: number;
  ai_cost_usd: unknown;
}

export async function adminOverview(): Promise<AdminOverview> {
  const month = currentMonth();
  const [usage, tenants] = await Promise.all([
    authDb().$queryRaw<UsageRow[]>`SELECT * FROM operator_company_usage(${month})`,
    authDb().tenant.findMany({
      orderBy: [{ name: "asc" }, { id: "asc" }],
      include: {
        memberships: { select: { role: true, user: { select: { email: true } } }, orderBy: { createdAt: "asc" } },
        invitations: {
          where: { invitedById: null, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
    }),
  ]);
  const byCompany = new Map(usage.map((u) => [u.tenant_id, u]));
  return {
    month,
    aiCostUsd: usage.reduce((sum, u) => sum + Number(u.ai_cost_usd), 0),
    limits: limitsIfSet(),
    companies: tenants.map((t) => {
      const u = byCompany.get(t.id);
      return {
        id: t.id,
        name: t.name,
        createdAt: t.createdAt.toISOString(),
        people: t.memberships.length,
        owners: t.memberships.filter((m) => m.role === "OWNER").map((m) => m.user.email),
        invited: t.memberships.length === 0 ? (t.invitations[0]?.email ?? null) : null,
        ownLimitUsd: t.aiMonthlyLimitUsd === null ? null : Number(t.aiMonthlyLimitUsd),
        invoices: u?.invoices ?? 0,
        inReview: u?.in_review ?? 0,
        paused: u?.paused ?? 0,
        failed: u?.failed ?? 0,
        lastAddedAt: u?.last_added_at?.toISOString() ?? null,
        added: u?.added ?? 0,
        approved: u?.approved ?? 0,
        approvedUnchanged: u?.approved_unchanged ?? 0,
        aiDocuments: u?.ai_documents ?? 0,
        aiCostUsd: Number(u?.ai_cost_usd ?? 0),
      };
    }),
  };
}

/** The website only shows the limits. The worker is what enforces them, and it does not start without. */
function limitsIfSet(): AiLimits | null {
  try {
    return aiLimits();
  } catch {
    return null;
  }
}

export interface NewCompany {
  companyId: string;
  emailed: boolean;
  /** Only when it could not be emailed, so that you can pass it on. */
  url?: string;
}

export async function addCompany(input: { name: string; ownerEmail: string; addedBy: string }): Promise<NewCompany> {
  await refuseTakenAddress(input.ownerEmail);
  const { tenantId } = await createCompany(input.name);
  await record(tenantId, "company.created", input.addedBy);
  return inviteOwner(tenantId, input.name, input.ownerEmail);
}

/**
 * Only while nobody has joined. Afterwards the owner invites people, because
 * otherwise an admin could give themselves access to a customer's invoices.
 */
export async function replaceOwnerInvitation(input: { companyId: string; email: string }): Promise<NewCompany> {
  const { companyId, email } = input;
  const company = await authDb().tenant.findUnique({ where: { id: companyId }, include: { _count: { select: { memberships: true } } } });
  if (!company) throw new ApiError(404, "Not found.");
  if (company._count.memberships > 0) throw new ApiError(409, "Someone has joined this company. Its owner can invite others.");
  await refuseTakenAddress(email);
  // At most one open link, so an older one cannot be used once the owner is in.
  await authDb().invitation.updateMany({
    where: { tenantId: companyId, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return inviteOwner(companyId, company.name, email);
}

async function inviteOwner(companyId: string, companyName: string, email: string): Promise<NewCompany> {
  const { emailed, url } = await createInvitation({ tenantId: companyId, companyName, email, role: "OWNER", invitedById: null });
  return { companyId, emailed, ...(emailed ? {} : { url }) };
}

async function refuseTakenAddress(email: string): Promise<void> {
  if (await authDb().user.findUnique({ where: { email: normalizeEmail(email) } })) {
    throw new ApiError(409, "This email address already has an account, and an account belongs to one company.");
  }
}

export async function setAiLimit(input: { companyId: string; monthlyLimitUsd: number | null; changedBy: string }): Promise<void> {
  const { companyId, monthlyLimitUsd, changedBy } = input;
  const { count } = await authDb().tenant.updateMany({ where: { id: companyId }, data: { aiMonthlyLimitUsd: monthlyLimitUsd } });
  if (count === 0) throw new ApiError(404, "Not found.");
  await record(companyId, "company.limit-changed", changedBy, { monthlyLimitUsd });
}

/** In the company's own history, so its owner can see it too when they download everything. */
async function record(tenantId: string, action: string, actor: string, detail?: { monthlyLimitUsd: number | null }): Promise<void> {
  await withTenant(tenantId, (tx) => recordAudit(tx, { tenantId, action, actor, ...(detail ? { detail } : {}) }));
}

/** Three missed rounds of the monitor, which looks every 5 minutes. */
const SILENT_AFTER_MINUTES = 15;

export type MonitorReport =
  | { state: "missing" }
  | { state: "silent" | "ok"; minutesAgo: number }
  | { state: "problems"; minutesAgo: number; problems: string[] };

/** What the monitor (scripts/monitor.ts) found in its last round. */
export async function monitorReport(now = Date.now()): Promise<MonitorReport> {
  let report: { at: string; problems: Array<{ text: string }> };
  try {
    report = JSON.parse(await readFile(path.join(process.env.STATUS_DIR ?? "", "problems.json"), "utf8"));
  } catch {
    return { state: "missing" };
  }
  const minutesAgo = Math.floor((now - Date.parse(report.at)) / 60_000);
  if (minutesAgo > SILENT_AFTER_MINUTES) return { state: "silent", minutesAgo };
  if (report.problems.length === 0) return { state: "ok", minutesAgo };
  return { state: "problems", minutesAgo, problems: report.problems.map((p) => p.text) };
}
