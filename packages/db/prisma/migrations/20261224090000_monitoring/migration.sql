-- What the monitor needs to know about every company together: counts and ages, never a name or a value.
CREATE FUNCTION worker_queue_health()
RETURNS TABLE (waiting INTEGER, oldest_wait_seconds INTEGER, failed_last_day INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH clock AS (SELECT now() AT TIME ZONE 'UTC' AS utc),
  -- Ready to be read, and nobody has taken it. The same rule as worker_claim_document, without paused ones.
  ready AS (
    SELECT GREATEST(q.uploaded_at, q.next_attempt_at, q.claimed_until) AS since
    FROM documents q, clock
    WHERE q.status IN ('UPLOADED', 'PARSING', 'PARSED', 'EXTRACTING', 'EXTRACTED', 'VALIDATING')
      AND (q.claimed_until IS NULL OR q.claimed_until < clock.utc)
      AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= clock.utc)
  )
  SELECT
    (SELECT count(*) FROM ready)::int,
    COALESCE((SELECT EXTRACT(EPOCH FROM clock.utc - min(ready.since)) FROM ready, clock GROUP BY clock.utc), 0)::int,
    (SELECT count(*) FROM documents d, clock WHERE d.status = 'FAILED' AND d.uploaded_at > clock.utc - interval '1 day')::int
$$;

REVOKE ALL ON FUNCTION worker_queue_health() FROM PUBLIC;
