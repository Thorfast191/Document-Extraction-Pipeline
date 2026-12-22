-- Creates `dep_app`, the restricted role that APP_DATABASE_URL connects as.
-- Row-level security only protects tenants when the app uses this role.
--
-- Run as the admin role, after `pnpm db:migrate`, and again after any
-- migration that adds a table. Safe to run more than once. Sets no password:
-- see docs/RUNBOOK.md.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'dep_app') THEN
    CREATE ROLE dep_app LOGIN;
  END IF;
END
$$;

ALTER ROLE dep_app NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;

GRANT USAGE ON SCHEMA public TO dep_app;

-- Shared reference data, the same for every tenant.
GRANT SELECT ON document_types TO dep_app;

-- Only tables with RLS switched on. A new table that forgets it stays
-- unreachable instead of leaking across tenants. `tenants` has no RLS, so it
-- is deliberately not granted: the app role must not list every customer.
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
