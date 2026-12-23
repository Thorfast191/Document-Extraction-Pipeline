# Runbook

Commands were re-run from a clean database on macOS (PostgreSQL 18, Node 24, pnpm 11) on
2026-12-23. Results and known problems: `docs/BASELINE.md`.

## Set up a local environment

This is for your own computer. For a server: `docs/SERVER.md`. When something goes wrong there:
`docs/INCIDENT.md`.

You need Node 22+, pnpm, PostgreSQL 17+ and Ollama. On macOS:

```bash
brew install postgresql@18 ollama
```

**1. Database.** Skip this if you already have an empty database. This makes an instance
used only by this project, on port 5440, reachable only from this computer:

```bash
export PATH="/opt/homebrew/opt/postgresql@18/bin:$PATH"
BASE=~/.local/share/invoice-inbox
mkdir -p $BASE/run && chmod 700 $BASE $BASE/run
initdb -D $BASE/postgres18 --auth-local=peer --auth-host=scram-sha-256 -E UTF8 --locale=C
printf "port = 5440\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = '$BASE/run'\n" >> $BASE/postgres18/postgresql.conf
pg_ctl -D $BASE/postgres18 -l $BASE/server.log -w start      # use `stop` to stop it
createdb -h $BASE/run -p 5440 invoice_inbox_dev
createdb -h $BASE/run -p 5440 invoice_inbox_test             # for `pnpm test` only
```

With this instance the admin role is your macOS user and needs no password:
`DATABASE_URL='postgresql://<mac-user>@localhost:5440/invoice_inbox_dev?host=/Users/<mac-user>/.local/share/invoice-inbox/run'`

**2. Settings.** Copy `.env.example` to `.env` and fill it in. Nothing loads it by itself,
so run this in every new terminal:

```bash
set -a; . ./.env; set +a
```

**3. App.** The order matters: the role script needs the tables to exist.

```bash
pnpm install
pnpm db:migrate                                                  # tables, RLS, Prisma client
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/create-roles.sql
psql "$DATABASE_URL" -c '\password dep_app'                      # asks for it; keeps it out of shell history
psql "$DATABASE_URL" -c '\password dep_auth'
psql "$DATABASE_URL" -c '\password dep_worker'
pnpm company:create "My Company" me@example.com                  # prints an invitation link for the owner
pnpm dev                                                         # http://localhost:3000
```

- The website needs `APP_DATABASE_URL` and `AUTH_DATABASE_URL`; the worker needs
  `APP_DATABASE_URL` and `WORKER_DATABASE_URL`. Neither needs the admin login. They refuse to
  start if one is missing, is the admin login, or can get around row-level security.
- Run `create-roles.sql` again after any migration that adds a table. It grants access only
  to tables with row-level security.
- `pnpm typecheck` fails until `pnpm db:migrate` has generated the Prisma client.
- `psql` rejects a URL containing Prisma's `?schema=public`; leave that part out.

**Tests** create and delete companies, so they refuse to run on a database without "test"
in its name. Point all four URLs at `invoice_inbox_test`, then:

```bash
(cd packages/db && npx prisma migrate deploy)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/create-roles.sql
pnpm test                       # apps/web/scripts needs Ollama running
```

**Browser tests** drive the Chrome on your computer through the whole product, with a fake AI
service: invitation, upload, correct, approve, export, delete, phone size, keyboard only.

```bash
pnpm --filter web run build && pnpm e2e
```

**4. Model and worker**, each in its own terminal:

```bash
ollama serve                    # first time only, in another terminal: ollama pull llava (4.7 GB)
pnpm worker
```

**5. Send one invoice through:** open the invitation link, create the account, and drop
`fixtures/invoices/AzureInterior.pdf` on the page. The worker reads it within seconds.

## Accounts

- **An owner can download everything** in Settings: one ZIP with every original file, its values,
  corrections and history. The limit is 4 GB; prepare a larger one by hand.
- **An owner can delete the account** in Settings, with the company name and their password. This
  removes all invoices, files, people and history at once. What the AI cost per month stays,
  under an id that no longer belongs to anyone. Older backups still hold the data.

- **New company:** on the admin page, or `pnpm company:create "Name" owner@example.com`. There is no
  public sign-up.
- **Admins** run the service. They see every company with its counts, costs and problems, can add a
  company and change its AI limit, but never see what is on an invoice. Only a command can make someone
  an admin, not the website: `pnpm admin:add you@example.com`, or `admin:remove`. The person needs an
  account first, so create your own company and accept its invitation. Then **Admin** appears in the menu.
- **An admin can replace the owner's invitation only until someone joins.** Otherwise they could invite
  themselves and read a customer's invoices.
- **New team member:** an owner invites them in Settings. Links work once, for 7 days.
- Links are emailed when `SMTP_URL` and `EMAIL_FROM` are set. Until then they are shown to
  the person who created them.
- **Sessions** last 24 hours after the last use. Resetting a password ends all of them.
- **Limits:** 10 sign-in attempts per email address and 30 per IP address in 15 minutes.

## Roll back

- **On a server:** one command, `docs/SERVER.md`.
- **The database** is never rolled back. Migrations only add things, so older code keeps working.
  To undo a bad migration, write a new one.

## Reprocess a batch

`pnpm worker` (`apps/web/scripts/worker.ts`) looks for waiting documents every 3 seconds and runs
each through `runExtractionPipeline`: parse, extract, validate, score, then approve or send to
review. `pnpm --filter web run worker --once` empties the queue and exits.

- **Several workers** can run side by side. The database hands each document to one worker.
- **A crash or restart loses nothing.** A worker holds a document for 3 minutes and renews that
  while it works. If it dies, another one starts the document again after that.
- **Stopping** (`Ctrl+C`, or `SIGTERM` from a service manager) finishes the document in hand first.
- **A temporary problem**, for example Ollama not running, is tried 3 times: at once, after 30
  seconds and after 3 minutes. Then the document is marked as failed, with a reason. People can
  press **Try again** in the inbox.
- **A file that can never be read** (damaged, password protected, too many pages) fails at once.

**Reprocessing replaces, not duplicates**: when `runExtractionPipeline` runs against a
document that already has an `Extraction`, the new one is linked to the most recent prior
one via `reprocessedFromId`, and any still-`PENDING` `ReviewItem` on the superseded
extraction is marked `DONE` in the same transaction — a reviewer never edits a record
that's no longer canonical. To reprocess by hand: set the `Document.status` to
`UPLOADED`, and the worker picks it up; `Extraction` history for the document is kept (not
deleted), queryable via `reprocessedFromId` / `reprocessedBy`.

**Upload limits:** 20 MB, 20 pages, 40 megapixels per image, 200 files per company in 10
minutes. The type is decided from the file's contents. Each file is read in its own process,
without access to any password, and stopped after 2 minutes.

**Files** live under `STORAGE_DIR` in `tenants/<company>/documents/<document>/`: the original
and its page images. Deleting a document deletes that folder and its rows. What remains is
the audit trail: who did what to which document id, and when.

## Backup and restore

```bash
DATABASE_URL=... pnpm db:backup
```

Writes `backups/<timestamp>/` (gitignored): `db.dump`, every company's data, and `files/`, a
copy of `STORAGE_DIR`. **It is not encrypted.** Treat it like the live data.

```bash
DATABASE_URL=... pnpm db:restore <backup-dir>     # no `--` before the folder
```

Defaults to a **dry run** that only prints what it would do. Add `--yes` to actually
execute: this drops and recreates every object in the target database, then copies the
stored files back into `STORAGE_DIR`. The database part is all or nothing. Files already in
`STORAGE_DIR` that are not in the backup are left there.

Then give the app its access back. It has none until you do:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/create-roles.sql
```

On a new server, also set the three role passwords, as in the setup steps above.

`pg_dump` must not be older than the server. If it is, the backup stops with "server version
mismatch"; set `PG_BIN_DIR` to the matching version (see `.env.example`).

Needs `pg_dump`/`pg_restore` reachable — set `PG_BIN_DIR` if they're not on PATH (common on
Windows even when installed; the scripts also check the standard
`C:\Program Files\PostgreSQL\<version>\bin` locations automatically).

These two commands are for your own computer, and their backups are not encrypted. A server makes its
own encrypted backup every day: `docs/SERVER.md`.

## Rotate keys

On a server: `docs/SERVER.md`, "Change a password, key or limit". On your own computer:

- **`AUTH_SECRET`**: replace it and restart. Everyone has to sign in again.
- **Database credentials** (`dep_app`, `dep_auth`, `dep_worker`, and the admin role used for
  `DATABASE_URL`): `psql "$DATABASE_URL" -c '\password <role>'`, then update the matching
  env var and restart. Nothing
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

## Measure accuracy

1. `pnpm label` opens a page on this computer where you type what each sample invoice says. It never
   shows what the AI read. Answers go to `fixtures/labels.json`, or to `private-samples/labels.json`
   for your own invoices, which git ignores.
2. `pnpm eval` reads every finished sample with the same code the worker uses, and compares.
   `pnpm eval --save` also writes `docs/ACCURACY.md`.

The comparison rules are in `docs/COMPARISON-RULES.md`. Mistakes are listed in
`packages/eval/.eval-output/mistakes.json`, except those in held-back samples: looking at them would
spoil the test.

## Cost per document

Every model call is saved as an `LlmCall` row (`purpose`, `model`, tokens, `duration_ms`,
`cost_usd`). Prices are in `packages/extract/src/prices.ts`, with the date they were checked.
A local model costs 0.

Monthly totals per company are in `ai_spending`, and are kept when documents are deleted:

```bash
psql "$DATABASE_URL" -c "select t.name, s.month, s.documents, s.cost_usd from ai_spending s left join tenants t on t.id = s.tenant_id order by 2 desc, 4 desc"
```

**Raise the limit for one company** (US dollars per month). Its paused invoices are read within
a minute:

```bash
psql "$DATABASE_URL" -c "update tenants set ai_monthly_limit_usd = 20 where id = '<company id>'"
```

The limits for everyone are `AI_LIMIT_PER_BUSINESS_USD` and `AI_LIMIT_TOTAL_USD`. Restart the
worker after changing them.
