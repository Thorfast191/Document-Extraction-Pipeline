-- Work queue: who is reading a document, until when, and how often it was tried.
ALTER TABLE "documents" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "claim_token" TEXT,
ADD COLUMN "claimed_until" TIMESTAMP(3),
ADD COLUMN "next_attempt_at" TIMESTAMP(3),
-- Finds files that were uploaded before. SHA-256 of the original file.
ADD COLUMN "content_hash" TEXT;

CREATE INDEX "documents_status_uploaded_at_idx" ON "documents"("status", "uploaded_at");
CREATE INDEX "documents_tenant_id_content_hash_idx" ON "documents"("tenant_id", "content_hash");

-- The worker serves every company, but its own login sees no table at all. These two functions
-- are everything it can do across companies. Only dep_worker may run them (create-roles.sql).

-- Hands out the oldest document that needs reading, to one worker only. That includes documents
-- whose worker disappeared: their claim has run out.
CREATE FUNCTION worker_claim_document(p_token TEXT, p_lease_seconds INTEGER)
RETURNS TABLE (id TEXT, tenant_id TEXT, attempts INTEGER)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE documents d
  SET claim_token = p_token,
      claimed_until = (now() AT TIME ZONE 'UTC') + make_interval(secs => p_lease_seconds),
      attempts = d.attempts + 1
  WHERE d.id = (
    SELECT q.id FROM documents q
    WHERE q.status IN ('UPLOADED', 'PAUSED', 'PARSING', 'PARSED', 'EXTRACTING', 'EXTRACTED', 'VALIDATING')
      AND (q.claimed_until IS NULL OR q.claimed_until < (now() AT TIME ZONE 'UTC'))
      AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= (now() AT TIME ZONE 'UTC'))
    ORDER BY q.uploaded_at, q.id
    LIMIT 1
    FOR UPDATE SKIP LOCKED
  )
  RETURNING d.id, d.tenant_id, d.attempts
$$;

-- What the spending limits need to know: one company's total, its own limit, and everyone's total.
CREATE FUNCTION worker_ai_spending(p_tenant_id TEXT, p_month TEXT)
RETURNS TABLE (own_usd NUMERIC, own_limit_usd NUMERIC, total_usd NUMERIC)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT
    COALESCE((SELECT cost_usd FROM ai_spending WHERE tenant_id = p_tenant_id AND month = p_month), 0),
    (SELECT ai_monthly_limit_usd FROM tenants WHERE id = p_tenant_id),
    COALESCE((SELECT SUM(cost_usd) FROM ai_spending WHERE month = p_month), 0)
$$;

REVOKE ALL ON FUNCTION worker_claim_document(TEXT, INTEGER), worker_ai_spending(TEXT, TEXT) FROM PUBLIC;
