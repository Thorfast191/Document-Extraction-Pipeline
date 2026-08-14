# Runbook

One page, per docs/BUILD-SPEC.md Gate 7. Commands are real and verified against this
repo as of 2026-08-14; nothing below is aspirational except where marked **NOT YET WIRED**.

## Deploy

There is no deploy target yet (no Dockerfile, no hosting config) — this repo has only ever
run locally. To stand up a fresh environment:

```bash
pnpm install
pnpm db:migrate                      # applies Prisma migrations, including the RLS migration
psql -d <db> -c "ALTER ROLE dep_app WITH PASSWORD '<pick one>'"   # dep_app has no default password
pnpm db:seed                         # optional: one demo tenant/schema/documents
pnpm dev                             # apps/web on :3000 (or next free port)
```

Required local services: PostgreSQL 17+ (reachable via `DATABASE_URL`/`APP_DATABASE_URL`),
Ollama with the `llava` model pulled (`OLLAMA_HOST`, defaults to `http://localhost:11434`).
Neither is started by any script here — they're assumed already running.

## Roll back

- **Schema/migration**: Prisma migrations are additive-only (CLAUDE.md) — there is no
  `db:migrate:down`. Rolling back a bad migration means writing and applying a new
  forward migration that undoes it, not reverting the migration file in place.
- **Application code**: standard `git revert` / redeploy of the previous commit. No
  release/version tagging exists yet to name "the previous deploy."

## Reprocess a batch

`pnpm worker` (→ `apps/web/scripts/worker.ts`) polls for `Document`s with `status:
"UPLOADED"` across all tenants and runs each through `runExtractionPipeline`
(`apps/web/scripts/pipeline.ts`): parse → resolve active schema → extract per field group
→ validate → derive confidence → auto-approve or enqueue for review. Run once and exit
(useful for batch/cron use) with:

```bash
DATABASE_URL=... APP_DATABASE_URL=... pnpm --filter web run worker -- --once
```

Omit `--once` for a long-running poll loop (5s interval, `Ctrl+C` to stop). There is no
real job queue (no Redis/BullMQ — unjustified at this scale) — this is single-process
polling via the admin connection; `withTenant` still scopes every actual read/write
through RLS. Failures (corrupt/encrypted/empty files, missing schema config) set
`Document.status = FAILED` with a human-readable `failureReason`, never a crash.

**Reprocessing replaces, not duplicates**: when `runExtractionPipeline` runs against a
document that already has an `Extraction`, the new one is linked to the most recent prior
one via `reprocessedFromId`, and any still-`PENDING` `ReviewItem` on the superseded
extraction is marked `DONE` in the same transaction — a reviewer never edits a record
that's no longer canonical. To reprocess by hand: reset the `Document.status` to
`UPLOADED` and rerun the worker; `Extraction` history for the document is kept (not
deleted), queryable via `reprocessedFromId` / `reprocessedBy`.

`POST /api/documents` (multipart form: `tenantId`, `documentTypeId`, `file`) creates the
`Document` row and writes the file to `storage/uploads/<tenantId>/`; the worker's next
poll picks it up. It enforces a 20MB max file size, an allowed-extension check
(pdf/jpg/jpeg/png/docx), and a per-tenant rate limit (10 uploads/60s) — the rate limit is
in-memory and single-process only, a real limitation for a multi-instance deployment, not
a placeholder. There is still no upload *UI* — this is API-only, verified via curl.

## Backup and restore

```bash
DATABASE_URL=... pnpm db:backup
```

Writes `backups/<timestamp>/` (gitignored) containing `db.dump` (a `pg_dump -Fc` dump of
the whole database — every tenant, since there's no per-tenant export) and, if
`storage/uploads/` exists, a `uploads/` copy of every original uploaded file — "including
original files in object storage" (Gate 7), except there's no object storage service yet,
so this is those same files on local disk. `manifest.json` records what was included.

```bash
DATABASE_URL=... pnpm db:restore -- <backup-dir>
```

Defaults to a **dry run** that only prints what it would do. Add `--yes` to actually
execute — this runs `pg_restore --clean --if-exists`, which drops and recreates every
object in the target database, and overwrites `storage/uploads/` with the backup's copy.
Verified end to end against a scratch database (`pg_dump` the real dev DB, restore into a
throwaway database, diff row counts — matched exactly), never against a database anyone
still needs without confirming the target first.

Needs `pg_dump`/`pg_restore` reachable — set `PG_BIN_DIR` if they're not on PATH (common on
Windows even when installed; the scripts also check the standard
`C:\Program Files\PostgreSQL\<version>\bin` locations automatically).

There is no automated/scheduled backup — this is a manual, on-demand script today.

## Rotate keys

- **Database credentials** (`dep_app`, the RLS-restricted app role; the admin/superuser
  role used for `DATABASE_URL`): `ALTER ROLE <role> WITH PASSWORD '<new>'`, then update
  the running process's `APP_DATABASE_URL` / `DATABASE_URL` env vars and restart. Nothing
  in this repo persists these to a file (CLAUDE.md: never write `.env*`/`secrets/`) — they
  live only in the deploying shell/process environment, so "rotate" is entirely an
  ops-side action.
- **Webhook signing secret** (`WEBHOOK_SIGNING_SECRET`, used by `@dep/export`'s
  `deliverWebhook` to HMAC-sign outgoing payloads): update the env var and restart; give
  receivers a grace window since there's no dual-secret/overlap support yet.
- **Ollama**: no key — it's an unauthenticated local service. If it's ever moved off
  `localhost`, this needs revisiting (see Gate 7 list).

## Add a schema field

Use `@dep/schema`'s `createSchemaVersion` (packages/schema/src/index.ts) — never edit an
existing `SchemaVersion`'s fields directly, since extractions resolve a specific immutable
version by id:

```ts
import { createSchemaVersion } from "@dep/schema";

await createSchemaVersion({
  tenantId,
  schemaId,
  fields: [...previousFields, { key: "new_field", label: "New Field", type: "STRING", groupKey: "..." }],
});
```

This marks the previous version inactive and creates version N+1 as active; every
extraction already created keeps resolving to the version it was created against
(`resolveSchemaVersion`), so this never changes the meaning of past records. New
extraction jobs pick up the new version via `getActiveSchemaVersion`. There is no admin UI
for this yet — it's a function call today.

## Cost per document

`packages/extract/src/client.ts` logs `[llm] model=... durationMs=... promptTokens=...
completionTokens=... costUsd=...` per call, and (since 2026-08-14) each call is also
persisted as an `LlmCall` row (`tenant_id`, `document_id`, `extraction_id`, `purpose`,
`model`, tokens, `duration_ms`, `cost_usd`) by `apps/web/scripts/pipeline.ts` in the same
transaction as the rest of the extraction. View the aggregated report at:

```
http://localhost:3000/admin?tenantId=<id>
```

Verified end to end: uploaded a real fixture, ran the worker, confirmed the resulting
`LlmCall` rows and that the admin page renders their aggregated tokens/duration/cost for
that document. **`costUsd` is hardcoded to `0`** — Ollama is free, so there's no real
per-call cost model wired up yet; the number reported is real (not a placeholder), it's
just currently always zero. If a paid provider is ever added, `costUsd` needs real
per-token pricing before this number means anything.
