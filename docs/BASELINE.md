# Baseline

Recorded 2026-12-23 on branch `phase-1-baseline`, starting from commit `3003c47`, before any
fix to the app itself. Later phases compare against this.

Machine: macOS 27.2.1 (arm64), 16 GB RAM, Node 24.14.1, pnpm 11.24.0, PostgreSQL 18.3,
Ollama 0.40.25 with `llava`.

## Checks

| Check | Result |
|---|---|
| `pnpm install --frozen-lockfile` | Passes |
| `pnpm typecheck` | Passes, 9 of 9 packages. Fails on a fresh clone until `pnpm db:migrate` runs |
| `pnpm test`, no AI model | 35 of 37 pass; the other 2 need the model |
| `pnpm test`, with `llava` | 37 of 37 pass, about 16 s |
| Production build | Passes on Next.js 14.2.35 |
| `pnpm lint` | Exits 0 but runs nothing: no package has a `lint` script |
| `pnpm audit --prod` | 42 advisories: 3 critical, 21 high, 16 moderate, 2 low |
| Parsing the 11 sample invoices | 11 of 11 parse. Two have 2 pages: `free_fiber`, `QualityHosting` |
| Backup, then restore to a scratch database | Works; row counts, RLS and grants match |
| Accuracy | **Not measured.** Every label in `fixtures/labels.json` is empty |

Production advisories by package:

| Package | Critical | High | Moderate | Low |
|---|---|---|---|---|
| `next` | 3 | 9 | 12 | 2 |
| `@xmldom/xmldom` | | 8 | 2 | |
| `postcss` | | 2 | 2 | |
| `mammoth` | | 1 | | |
| `source-map-js` | | 1 | | |

The three critical `next` advisories need 15.5.28 or later.

## One invoice, end to end

`fixtures/invoices/AzureInterior.pdf`, sent with the runbook steps:

| Step | Result |
|---|---|
| Upload through `POST /api/documents` | 201 |
| Worker | 5.9 s with the model already loaded; 3 model calls. The first call after starting Ollama took 10.9 s |
| Outcome | `NEEDS_REVIEW`, listed in the review queue |
| Review screen | Opens with the page image and all 5 fields |

**All 5 values from `llava` were wrong**, and none of them appears on the page. All 5 were marked
as not found and scored 0.20 to 0.45, so nothing was auto-approved. This is one invoice, not an
accuracy measurement.

## Known problems

Each was reproduced by running it, except where marked "read in code".

### Data safety

1. **No login.** Knowing a tenant id is enough to read its invoices over HTTP. (Phase 2)
2. **Missing `APP_DATABASE_URL` removes tenant isolation.** The app falls back to the admin
   role. The isolation tests fail: tenant A reads tenant B's document. (Phase 2)
3. **The audit trail can be forged.** The server accepts any `correctedBy` and any
   `originalValue` from the browser, without comparing it to the stored value. (Phase 2)
4. **A failed backup prints the full database URL**, password included. (Phase 2)
5. **File content is not checked at upload.** A text file named `.pdf` is accepted, then fails
   in the worker. (Phase 2)

### Wrong values

6. **A wrong total can be auto-approved, and a right one flagged.** Confidence only asks
   whether the value appears somewhere on the page. On `AzureInterior.pdf`, eight amounts that
   are not the total (line amounts, group subtotals, tax) each score 1.00 as the total. The
   printed total scores 0.45, because the parser stores that number without its `$` and the
   match fails. The second-pass and field-history signals are fixed at 1.0, and the schema made
   by `pnpm db:seed` has no subtotal or tax to check against. (Phases 3 and 4)
7. **Only page 1 is sent to the model.** (Phase 3; read in code)

### Missing or broken

8. **A reviewer cannot approve an invoice.** No code sets a reviewed document to approved, so
   it stays in the queue after every field is corrected. (Phase 5)
9. **Line items are not shown on the review screen.** (Phase 5; read in code)
10. **Any model failure leaves a document stuck** in `EXTRACTING`, with no reason and no retry,
    not only a crash. This happens with Ollama running normally too: of the 3 different sample
    invoices sent through, `AmazonWebServices.pdf` and `coolblue1.pdf` failed with "token repeat
    limit reached" and got stuck. (Phases 3 and 5)
11. **An upload can fail if the worker looks too early.** The row is saved as ready before the
    file is written. A row in that state goes straight to `FAILED`. (Phase 5)
12. **Export does not check for approval**, so unapproved data could be exported. Nothing in
    the web app calls it yet. (Phase 5; read in code)
13. **Backups leave out page images and exports.** (Phase 6; read in code)
14. **The worker logs file names.** (Before production)

## Status after Phase 2 (2026-12-23)

Fixed: 1 to 5, 8, 9 and 11 to 14 above. No known advisory is left in production
dependencies (`pnpm audit --prod`). Item 10 is half fixed: a document that fails is now
marked "Could not read" instead of being stuck, but it is not retried yet.

## Status after Phase 3 (2026-12-23)

Fixed: 7. Every page is read now. Problem 6 remains, so invoices are no longer approved
automatically unless `AUTO_APPROVE=on`. A test shows why: an invoice whose text tells the model
to report 0.00 for every amount passes all of today's checks if the model obeys
(`apps/web/scripts/hosted-ai.test.ts`). To fix in Phase 4: "0" also counts as found on the page
when the page only contains it inside another number, such as "2023".

`pnpm lint` does nothing: no package defines a lint script.

## Status after Phase 5 (2026-12-23)

Fixed: 10. A temporary failure is tried 3 times, a crashed worker's document is picked up again,
and a failed one has a "Try again" button. Also found and fixed: photos from phones that write
the rotation tag in the less common byte order were read sideways.

## Found while preparing Phase 4 (2026-12-23)

- Fixed: "0" counted as found on the page inside "2023", and "10.00" inside "110.00".
- Fixed: "Rs. 500.00" and "Tk. 500.00" were read as 0.5 by the arithmetic checks, "1,5" as 15.
- Changed: a total of 0 or less always goes to a person.
- Still open: wrong amounts that are printed on the page and add up pass every check
  (`apps/web/scripts/hosted-ai.test.ts`). One reason to keep `AUTO_APPROVE` off.
- To measure: a field that is simply not on the invoice, such as a due date, lowers the score as if it
  were doubtful. That sends good invoices to a person.

## Found while preparing Phase 6 (2026-12-23)

- Fixed: expired logins, with their IP address, stayed in the database forever. Now removed hourly.
- Fixed: deleting an invoice while it was being read counted as an error, and would have sent an alert.
- Fixed: creating two companies at the same moment on an empty database failed. The first run of the
  attack tests on a new server does that.
- Fixed: every deploy downloaded pnpm and Prisma's engine again, and left 4 GB of build cache behind.
- `docs/SERVER.md` has the results of the deploy, rollback, backup and restore tests.

## Dashboards, added on the owner's request (2026-12-23)

- `/dashboard` for each company, `/admin` for the people who run the service (`docs/RUNBOOK.md`, "Accounts").
- Not tried in Docker since: the website there now gets the two AI limits, and `inbox.sh` has an `admin` command.
- Admins sign in with a password only. A second step, such as a code from a phone, does not exist yet.

## Fixed in Phase 1

- Nothing created the `dep_app` role, so the runbook failed on a new database. Added
  `packages/db/scripts/create-app-role.sql`, since renamed to `create-roles.sql`.
- The documented restore command failed because of an extra `--`.
- `pg_dump` older than the server stops the backup. Documented `PG_BIN_DIR`.
- The link printed by `seed:review-demo` opened an error page.
- Added `.env.example`.
