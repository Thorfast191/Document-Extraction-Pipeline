-- Creates the restricted roles the running app connects as. The admin role is
-- only for migrations, backups and operator scripts.
--
--   dep_app    APP_DATABASE_URL    customer data, always behind row-level security
--   dep_auth   AUTH_DATABASE_URL   logins, team membership, rate limits
--   dep_worker WORKER_DATABASE_URL  three functions about the queue and spending, and no table
--
-- Run as the admin role after `pnpm db:migrate`, and again after any migration
-- that adds a table. Safe to run more than once. Sets no passwords: see
-- docs/RUNBOOK.md.

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['dep_app', 'dep_auth', 'dep_worker'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I LOGIN', r);
    END IF;
    EXECUTE format('ALTER ROLE %I NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION', r);
    EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', r);
  END LOOP;
END
$$;

-- dep_app: shared reference data, plus only tables with RLS switched on. A new
-- table that forgets RLS stays unreachable instead of leaking across tenants.
GRANT SELECT ON document_types TO dep_app;

DO $$
DECLARE
  t regclass;
BEGIN
  FOR t IN
    SELECT c.oid::regclass
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO dep_app', t);
  END LOOP;
END
$$;

-- The audit trail can be added to, and removed with the whole account, but not rewritten.
REVOKE UPDATE ON audit_events FROM dep_app;

-- Spending only ever goes up, whatever is deleted.
REVOKE DELETE ON ai_spending FROM dep_app;

-- dep_auth: login tables and team membership. No access to any invoice data.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON users, sessions, accounts, verifications, memberships, invitations, rate_limits
  TO dep_auth;
-- DELETE only works on a company whose invoices are already gone: foreign keys see to that.
GRANT SELECT, INSERT, UPDATE, DELETE ON tenants TO dep_auth;
-- The admin pages: who may open them, and counts per company. Nobody can make themselves an operator.
GRANT SELECT ON operators TO dep_auth;
REVOKE ALL ON FUNCTION operator_company_usage(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION operator_company_usage(TEXT) TO dep_auth;

-- dep_worker: hands out documents to read, across companies. The reading itself runs as dep_app.
REVOKE ALL ON FUNCTION worker_claim_document(TEXT, INTEGER), worker_ai_spending(TEXT, TEXT), worker_queue_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION worker_claim_document(TEXT, INTEGER), worker_ai_spending(TEXT, TEXT), worker_queue_health() TO dep_worker;
