-- Row-level security: every tenant-owned table carries its own tenant_id
-- column (see schema.prisma for rationale). Policies restrict rows to
-- tenant_id = current_setting('app.tenant_id') for any role that is not
-- the table owner or a superuser. The migration/seed role (postgres) is
-- the table owner, so it always bypasses RLS by default -- application
-- code must use the restricted `dep_app` role (see packages/db/src/client.ts
-- `withTenant`) for RLS to have any effect.
--
-- `tenants` and `document_types` are intentionally excluded: `tenants` IS
-- the tenant table (no tenant_id column on itself), and `document_types` is
-- global reference data shared by all tenants.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'schemas',
    'schema_versions',
    'fields',
    'documents',
    'pages',
    'blocks',
    'extractions',
    'extraction_fields',
    'extraction_line_items',
    'extraction_line_item_values',
    'validations',
    'review_items',
    'corrections',
    'exports',
    'eval_labels'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_setting(''app.tenant_id'', true))',
      t
    );
  END LOOP;
END
$$;
