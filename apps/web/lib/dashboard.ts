import { withTenant } from "@dep/db";
import { currentMonth } from "./ai-budget";

/** What a company sees about its own work. Everything runs inside that company's own data. */

export interface MonthRow {
  /** Such as "2026-12". Months are UTC, like the reading limit. */
  month: string;
  added: number;
  approved: number;
  /** Approved without changing a single value. */
  approvedUnchanged: number;
}

export interface Activity {
  id: string;
  at: string;
  actor: string;
  text: string;
  document: { id: string; name: string } | null;
}

export interface CompanyDashboard {
  waiting: { review: number; paused: number; failed: number; notExported: number };
  /** Oldest first. The last one is this month. */
  months: MonthRow[];
  activity: Activity[];
}

const MONTHS = 6;
const RECENT = 8;

const ACTIVITY: Record<string, string> = {
  "document.uploaded": "added",
  "document.approved": "approved",
  "document.reopened": "reopened",
  "document.retried": "tried again",
  "document.exported": "exported",
  "document.deleted": "deleted an invoice",
  "team.invited": "invited someone to the team",
  "team.removed": "removed someone from the team",
  "company.renamed": "changed the company name",
  "account.exported": "downloaded everything",
};

export async function companyDashboard(tenantId: string): Promise<CompanyDashboard> {
  const first = `${currentMonth()}-01`;
  return withTenant(tenantId, async (tx) => {
    const byStatus = await tx.document.groupBy({ by: ["status"], _count: true });
    const count = (status: string) => byStatus.find((s) => s.status === status)?._count ?? 0;
    const months = await tx.$queryRaw<MonthRow[]>`
      WITH months AS (
        SELECT start, start + interval '1 month' AS stop
        FROM generate_series(${first}::timestamp - make_interval(months => ${MONTHS - 1}::int), ${first}::timestamp, interval '1 month') start
      )
      SELECT
        to_char(m.start, 'YYYY-MM') AS "month",
        (SELECT count(*) FROM documents d WHERE d.uploaded_at >= m.start AND d.uploaded_at < m.stop)::int AS "added",
        count(a.id)::int AS "approved",
        (count(a.id) FILTER (WHERE NOT EXISTS (
          SELECT FROM corrections c
          JOIN review_items r ON r.id = c.review_item_id
          JOIN extractions e ON e.id = r.extraction_id
          WHERE e.document_id = a.id
        )))::int AS "approvedUnchanged"
      FROM months m
      LEFT JOIN documents a ON a.approved_at >= m.start AND a.approved_at < m.stop
      GROUP BY m.start, m.stop
      ORDER BY m.start`;

    const events = await tx.auditEvent.findMany({
      where: { action: { in: Object.keys(ACTIVITY) } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: RECENT,
    });
    const documents = await tx.document.findMany({
      where: { id: { in: events.flatMap((e) => e.documentId ?? []) } },
      select: {
        id: true,
        originalFilename: true,
        extractions: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { fields: { where: { field: { key: "vendor_name" } }, select: { value: true } } },
        },
      },
    });
    const names = new Map(documents.map((d) => [d.id, d.extractions[0]?.fields[0]?.value ?? d.originalFilename]));
    return {
      waiting: { review: count("NEEDS_REVIEW"), paused: count("PAUSED"), failed: count("FAILED"), notExported: count("APPROVED") },
      months,
      activity: events.map((e) => {
        const name = e.documentId ? names.get(e.documentId) : undefined;
        const gone = e.documentId && !name && e.action !== "document.deleted";
        return {
          id: e.id,
          at: e.createdAt.toISOString(),
          actor: e.actor,
          text: `${ACTIVITY[e.action]}${gone ? " an invoice that was deleted later" : ""}`,
          document: e.documentId && name ? { id: e.documentId, name } : null,
        };
      }),
    };
  });
}
