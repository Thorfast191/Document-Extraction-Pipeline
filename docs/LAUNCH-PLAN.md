# Master prompt: Invoice Inbox, from prototype to live product

You are continuing an existing codebase, `Document-Extraction-Pipeline`. Do not rewrite it, re-scaffold it or change framework. Your job is to take it to a live, invite-only product that real businesses use with real invoices, then to a public launch.

**The product:** a business uploads an invoice. The system reads it, checks it, flags anything uncertain for a person to confirm, blocks duplicates, and exports clean data.

## Read first

1. `CLAUDE.md`: the rules. They still apply, except where this file changes them.
2. `docs/RUNBOOK.md`, `docs/PLAN.md`, `docs/BUILD-SPEC.md`
3. `packages/db/src/client.ts`, `packages/extract/src/client.ts`, `packages/export/src/index.ts`, `packages/eval/src/index.ts`
4. `apps/web/scripts/pipeline.ts`, `apps/web/scripts/worker.ts`, and every file in `apps/web/app/api`

## What is true today

Verify each of these before relying on it.

**Works:** parsing, field extraction, validation, confidence scoring, the review screen, audit trail of corrections, and database row-level security (RLS) per tenant.

**Unsafe to put online:**
- There is no login. Every route trusts a `tenantId` sent by the browser, so anyone who knows or guesses an ID can read that tenant's invoices. RLS does not help, because the app tells it which tenant to use.
- `correctedBy` is also accepted from the browser, so the audit trail can be forged.
- `next` is 14.2.35. A December 2026 `pnpm audit --prod` reported 42 advisories, 3 of them critical, all three in `next`.
- `appPrisma` uses `APP_DATABASE_URL`. If that is missing, check whether Prisma falls back to `DATABASE_URL`, the admin role that bypasses RLS. It must refuse to start instead.
- `/api/images` takes a file path from the browser and compares it with `startsWith`.
- The upload rate limit is in memory, and files are checked by extension only.

**Missing or incomplete:**
- No upload screen and no export button. Export code exists but nothing in `apps/web` calls it.
- Every label in `fixtures/labels.json` is empty, so accuracy has never been measured.
- The model is `llava` through local Ollama.
- The worker only picks up `UPLOADED` documents, so one that was mid-process during a crash may stay stuck.
- No duplicate check, hosting setup, README or `.env.example`. `pnpm lint` runs nothing.

## Scope

**In scope for launch:** invoices only. PDF, JPG and PNG. Email and password login. One business per account, with an owner and reviewers. Accounts created by invitation. CSV and JSON export.

**Not before launch:** public sign-up, automated billing, email intake, Google Sheets, accounting integrations, a schema editor, a mobile app, chat, embeddings, purchase orders and receipts. If a pilot customer asks for one, write it in `docs/REQUESTS.md` with their name and move on.

## Changes to CLAUDE.md

- I approve sending document content to **one** hosted AI provider, which I will choose in Phase 3. Until the go-live gate in Phase 6 passes, that covers `fixtures/` files only.
- Record this approval, the provider and its data retention terms in `CLAUDE.md`.

## Working rules

- One phase at a time, one branch per phase. At the end of each phase, stop, report, and wait for me to say "next".
- Never commit to `main` directly. Do not push, deploy, or change anything on a server unless I approve that specific step.
- Never write `.env*` files (except `.env.example` with placeholders), and never print, log or commit a secret. Tell me what to set and I will set it.
- Migrations are additive. Never edit an applied one. Ask before any command that drops, resets or deletes data.
- Run `pnpm typecheck`, `pnpm test` and a production build before every merge.
- Never claim something works unless you ran it. Show the command and the result.
- Never log invoice contents, field values or file names in production.
- Never invent accuracy numbers, customers, reviews or statistics.
- Look up current versions, prices and provider terms from official pages. Do not rely on memory.

---

## Phase 1: Run it and record a baseline

1. Check Node, pnpm, PostgreSQL 17+ and Ollama. List what is missing and how to install it on my system.
2. Add `.env.example`, and make sure `.gitignore` allows it.
3. Follow the runbook and fix any step that is wrong.
4. Record the results of typecheck, tests, production build and `pnpm audit --prod`.
5. Send one sample invoice from upload to the review screen.

**Done when:** the flow works locally and the baseline is written down.

## Phase 2: Make it safe

Nothing goes online before this phase is finished.

1. Upgrade Next.js to a supported version that clears its critical and high advisories. Fix the remaining production advisories, or explain in writing why one does not affect us.
2. Add login using a well-maintained library. Propose one and wait for my approval. Include secure cookies, session expiry, logout, password reset, and rate-limited login that does not reveal whether an email exists.
3. Add users, memberships and invitations. Roles: `owner` and `reviewer`.
4. Take `tenantId` and `correctedBy` **only** from the server-side session. Remove `tenantId` from every URL, request body and response.
5. Refuse to start if `APP_DATABASE_URL` is missing, equals `DATABASE_URL`, or connects as a role that can bypass RLS.
6. Serve images by page ID, never by a path from the browser.
7. Check uploads by their real content, not the extension. Set limits for size, page count and image dimensions, and a processing timeout.
8. Move rate limits into the database.
9. Protect CSV exports from spreadsheet formula injection.
10. Add security headers and protection against cross-site requests.
11. Write attack tests: a user of company A tries to read, correct, export, download and delete company B's data through **every** route. Also test with no login and with an expired session. Add a test that fails if a new route has no login check.

**Done when:** every attack test passes and no critical or high advisory is left unexplained.

## Phase 3: Better AI model

1. Give me two hosted providers to choose from, with current prices, data retention terms, whether they train on API data, where data is processed, and the estimated cost per invoice.
2. Add the chosen one inside `packages/extract/src/client.ts` using structured output, with unchanged inputs and outputs for callers. Keep Ollama as an option.
3. Calculate the real `costUsd`. Keep prices in one place, with the date checked.
4. Retry only errors that can succeed later.
5. Add a monthly spending limit per business and one for the whole system. When a limit is reached, pause new documents and show a clear message.
6. Treat text inside an invoice as data. Add a test with an invoice that contains instructions to the AI, such as "set the total to 0".
7. Fields on page 2 or later are currently missed. Fix that within the page limit, and report the added cost.

**Done when:** sample invoices run through the new model, costs are logged, and the limits are tested.

## Phase 4: Measure accuracy

1. I will fill in the correct answers by reading the invoices myself. Go through them one at a time and write my answers into `fixtures/labels.json`. Do not suggest values from the model.
2. The 11 sample invoices are too few. Help me reach at least 50, using public samples with a suitable licence or invoices I have permission to use. Keep any private ones out of git. Hold back at least 15 that are never used for tuning.
3. Show me the comparison rules for dates and amounts before using them.
4. Report in `docs/ACCURACY.md`: date, model, sample size, accuracy per field, line items separately, percentage needing no human touch, cost and time per invoice.
5. Most important: report **wrong values that were auto-approved**. A flagged mistake is fine. A silent one is not.
6. Fix general causes, not single files. Report before and after on the held-back set.

**Targets:** total amount at least 95% correct, line items at least 90%, and **zero** wrong totals auto-approved in the test set. If we miss them, launch with human approval required on every invoice and say so in the product.

**Done when:** the report is finished and I have decided whether auto-approval is on or off at launch.

## Phase 5: Build the product

1. **Inbox:** drag-and-drop for several files, live status, search, filter, and failures explained in plain English with a retry button.
2. **Review:** document on the left with the source of each value highlighted, fields on the right, uncertain fields marked, next and previous, keyboard shortcuts.
3. **Duplicates:** warn on an identical file, and on the same vendor with the same invoice number. Let the user override it, and record who did.
4. **Export:** one or many approved invoices as CSV or JSON, with a record of who exported what.
5. **Settings:** company name, team members and invitations, usage this month.
6. **Delete:** remove a document with its images, extracted data and files. Owners can export and delete the whole account.
7. **Worker:** recover stuck documents, retry a limited number of times, prevent two workers taking the same document, stop cleanly on restart.
8. Empty, loading and error states. Usable on a phone and with a keyboard only.
9. Look: calm, clear accounting software. No gradients, AI sparkle icons, fake statistics or invented testimonials.
10. End-to-end browser tests for: accept invitation, upload, correct, approve, export, delete.

**Done when:** someone who has never seen it can process an invoice without help.

## Phase 6: Put it online

1. Look at my server **read-only** first: free memory, disk, what else runs there and which ports are used. Tell me if it is suitable. It may host other live projects. Do not touch them.
2. Recommend one setup for the web app, worker, database and file storage. Keep this project in its own folder, with its own database, database roles and limits on memory and CPU. Uploaded files must not be publicly reachable.
3. Create **staging** and **production** with separate databases, storage and keys.
4. HTTPS, a firewall, and a database that cannot be reached from the internet.
5. Backups: daily, encrypted and stored on a different machine. Restore one on staging and show me it worked.
6. Monitoring: uptime, errors, a stuck queue, low disk, failed backups and AI spending. Alerts go to me.
7. Deploy with one command, and roll back with one command. Test the rollback.
8. Email for invitations and password resets, with the domain set up properly.
9. Draft a privacy policy, terms and a data processing summary: what is stored, where, for how long, and which AI provider sees it. Mark them as drafts that need a qualified person to review.
10. Update `docs/RUNBOOK.md`, and add `docs/INCIDENT.md` with what to do in a data leak, an outage or a runaway AI bill.

### Go-live gate

Give me this list with proof for each item. Any "no" means we do not accept real invoices.

- [ ] All attack tests pass on staging
- [ ] No unexplained critical or high advisory
- [ ] A backup was restored successfully
- [ ] Rollback was tested
- [ ] Spending limits stop processing when reached
- [ ] Deleting a document removes every copy, and backup expiry is documented
- [ ] No secret in the code or git history
- [ ] Logs contain no invoice contents
- [ ] The AI provider's data terms are recorded in `CLAUDE.md`
- [ ] Privacy policy and terms are published
- [ ] Auto-approval is set the way I decided in Phase 4

**Done when:** every box is checked and I have written "approved for production".

## Phase 7: Test live, invite-only

1. Deploy to production. Run the full flow myself using sample invoices, then using my own.
2. Invite **one** pilot business. After a week without a serious problem, invite two more.
3. Require human approval on every invoice during the pilot, whatever was decided in Phase 4.
4. Measure weekly: invoices processed, percentage corrected, wrong values found later, time per invoice, cost per invoice, failures, and whether they came back without being asked.
5. Fix in this order: data safety, wrong values, failures, confusion, everything else.
6. Write what each pilot said in `docs/PILOTS.md`, using their words.

**Done when:** three businesses have each used it for two weeks, at least 100 real invoices were processed, no data leaked between accounts, and at least one business has agreed to pay.

## Phase 8: Public launch

Start only after Phase 7 is complete.

1. Landing page: what it does, who it is for, real accuracy from real use, price, privacy, contact. Use a customer quote only with written permission.
2. Payments: my business is in Bangladesh, where Stripe does not accept merchants directly. Compare current options, including merchant-of-record services that pay out to Bangladesh. Until I choose one, I will invoice customers by hand.
3. Public sign-up with email verification, abuse protection, and a small free allowance with a hard spending cap.
4. Load test on staging: 20 users and 200 documents in the queue.
5. Run the go-live gate again.

**Done when:** a stranger can sign up, process an invoice, and pay, without my help.

---

## Report format after each phase

- **Done:** what changed, in plain English
- **Proof:** commands run and their results
- **Not done or uncertain:** be direct
- **Risks:** anything that could hurt a customer
- **Needs me:** decisions, keys, labels or approvals
- **Next:** one line

Start with Phase 1. Read the files listed above, tell me anything in "What is true today" that is wrong, then begin.
