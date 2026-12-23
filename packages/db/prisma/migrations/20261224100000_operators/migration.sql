-- The people who run the service. The website can read this list but not change it:
-- only `pnpm admin:add` can, with the database's admin login.
CREATE TABLE "operators" (
    "user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "operators_pkey" PRIMARY KEY ("user_id"),
    CONSTRAINT "operators_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Always there, so that a new company never has to create it.
INSERT INTO "document_types" ("id", "key", "label") VALUES ('invoice', 'invoice', 'Invoice') ON CONFLICT ("key") DO NOTHING;

-- What the admin page may know about each company: counts, a date and the cost. Never a name, a value or a file.
-- A company that was deleted this month still has a row, so that the costs add up.
CREATE FUNCTION operator_company_usage(p_month TEXT)
RETURNS TABLE (
  tenant_id TEXT, invoices INTEGER, added INTEGER, in_review INTEGER, paused INTEGER, failed INTEGER,
  approved INTEGER, approved_unchanged INTEGER, last_added_at TIMESTAMP, ai_documents INTEGER, ai_cost_usd NUMERIC
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH month AS (SELECT (p_month || '-01')::timestamp AS start, (p_month || '-01')::timestamp + interval '1 month' AS stop),
  counted AS (
    SELECT
      d.tenant_id,
      count(*) AS invoices,
      count(*) FILTER (WHERE d.uploaded_at >= month.start AND d.uploaded_at < month.stop) AS added,
      count(*) FILTER (WHERE d.status = 'NEEDS_REVIEW') AS in_review,
      count(*) FILTER (WHERE d.status = 'PAUSED') AS paused,
      count(*) FILTER (WHERE d.status = 'FAILED') AS failed,
      count(*) FILTER (WHERE d.approved_at >= month.start AND d.approved_at < month.stop) AS approved,
      count(*) FILTER (WHERE d.approved_at >= month.start AND d.approved_at < month.stop AND NOT EXISTS (
        SELECT FROM corrections c
        JOIN review_items r ON r.id = c.review_item_id
        JOIN extractions e ON e.id = r.extraction_id
        WHERE e.document_id = d.id
      )) AS approved_unchanged,
      max(d.uploaded_at) AS last_added_at
    FROM documents d, month
    GROUP BY d.tenant_id
  ),
  spent AS (SELECT s.tenant_id, s.documents, s.cost_usd FROM ai_spending s WHERE s.month = p_month)
  SELECT
    COALESCE(counted.tenant_id, spent.tenant_id),
    COALESCE(counted.invoices, 0)::int, COALESCE(counted.added, 0)::int, COALESCE(counted.in_review, 0)::int,
    COALESCE(counted.paused, 0)::int, COALESCE(counted.failed, 0)::int, COALESCE(counted.approved, 0)::int,
    COALESCE(counted.approved_unchanged, 0)::int, counted.last_added_at,
    COALESCE(spent.documents, 0)::int, COALESCE(spent.cost_usd, 0)
  FROM counted FULL JOIN spent ON spent.tenant_id = counted.tenant_id
$$;

REVOKE ALL ON FUNCTION operator_company_usage(TEXT) FROM PUBLIC;
