# BUILD-SPEC.md — Document Extraction Pipeline

Save at `docs/BUILD-SPEC.md` alongside `CLAUDE.md`. Single source of truth for the build.
Claude Code re-reads it at every phase, so it survives context compaction.

---

## 0. Fill this in before anything else

| Field | Value |
|---|---|
| v1 document type | `<FILL IN — ONE type. e.g. "supplier invoices">` |
| Who does this today | `<FILL IN — role and hours/week>` |
| Fields to extract | `<FILL IN — list them; be exact>` |
| Which field must never be wrong | `<FILL IN>` |
| Required accuracy to be useful | `<FILL IN — e.g. "95% on totals, 90% on line items">` |
| Where the data goes afterwards | `<FILL IN — e.g. "pasted into Xero">` |
| Volume | `<FILL IN — docs/month>` |
| Languages / locales | `<FILL IN — date formats, decimal separators, currencies>` |

**One document type for v1.** Not three. Not "invoices and receipts". One.

Rows 4, 5 and 8 decide the confidence thresholds and where the build is hardest.

---

## 1. How to work through this document

Seven phases, each with an exit gate. **Stop at every gate, report the required evidence,
and wait for my approval.** Do not chain phases.

Re-read `CLAUDE.md` and this file at the start of every phase; do not rely on memory of
earlier turns.

At the end of every phase, state what passed, what failed, and what you are unsure about.
Plain uncertainty is more useful than confident summaries.

If a requirement looks wrong, stop and say so rather than working around it.

---

## Phase 1 — Plan and sample analysis

**No implementation code.**

First, before designing anything, analyse the sample documents in `fixtures/`:

- How many distinct layouts are present for this single document type?
- For each target field: where does it appear, is it labelled consistently, how many
  formats does its value take?
- Which fields are missing from some documents entirely?
- Which fields are ambiguous (two candidates on the page)?
- How do line-item tables vary: column count, headers, multi-page continuation, nested rows?

Then produce the plan:

1. Postgres schema: document_types, schemas, schema_versions, fields, documents,
   pages, blocks (with bbox), extractions, extraction_fields, validations,
   review_items, corrections, exports, eval_labels. Every index justified.
2. The field-extraction strategy: which fields are grouped into one call and why.
3. The confidence formula, expressed concretely. Which signals, what weights, what
   thresholds for auto-approve vs review.
4. The validation rules for this document type, including cross-field arithmetic.
5. The line-item strategy, treated separately from header fields.
6. Package boundaries and public exports.
7. The three highest technical risks and how to de-risk each in week one.

Ask about anything where a wrong assumption is expensive to reverse.

**Gate 1:** Sample analysis and plan written to `docs/PLAN.md`. I have read and approved.

---

## Phase 2 — Schema and skeleton

- Prisma schema, migration applied cleanly
- Package skeletons with typed interfaces only; bodies throw `not implemented`
- Schema versioning working: a schema can be edited, and existing extractions still
  resolve against the version they were created with
- Tenant isolation at the row level, with a test proving tenant A cannot read tenant B
- Seed script: one tenant, one document type, one schema version, three sample documents

**Gate 2:** `pnpm typecheck` passes, migration applies, isolation test passes, schema
versioning test passes. Show test output.

---

## Phase 3 — Parsing

Everything downstream inherits this phase's quality.

- Layout-aware PDF and DOCX parsing: text blocks with **bounding boxes**, page numbers,
  reading order, heading hierarchy
- Table detection with cell-level coordinates, including tables continuing across pages
- Scanned/image-only page detection routed to OCR; if OCR is unavailable, mark the page
  unprocessed and surface it — never drop content silently
- Deterministic block ids stable across reprocessing of the same file
- A debug view that renders the parsed blocks as overlays on the page image

**Gate 3:** Show the debug overlay for each fixture. Report what parsed correctly, what
did not, and the exact failure mode of each miss. Do not present a clean summary that
hides dropped content.

---

## Phase 4 — Extraction and eval, together

Extraction without measurement is guesswork. Build both or neither.

Extraction:
- Classify the document type; reject or flag anything that is not the v1 type
- Load the correct schema version
- Extract fields via structured output, grouped per the plan
- **Ground every value**: locate it in the parsed blocks and attach page + bbox. If a
  value cannot be grounded, mark it ungrounded rather than guessing a location.
- Line items via the separate table path
- Compute derived confidence per `CLAUDE.md`. Never pass through model self-reported
  confidence.

Eval:
- `pnpm eval` runs against `fixtures/labels.json`
- Reports **per-field** precision and recall, grounding rate, and STP-rate at the
  configured thresholds
- Diffs against the previous run

Hand-label at least 20 fixture documents before running eval. Machine-generated labels
are not acceptable as ground truth here — say so if I try to skip this.

**Gate 4:** Baseline per-field numbers reported. **Tune nothing yet.** I want the honest
starting point.

---

## Phase 5 — Validation and review queue

- Validation rules: types, formats, locale-aware dates and numbers, cross-field
  arithmetic (line items sum to subtotal, subtotal plus tax equals total), reference
  lookups
- Validation failures lower confidence and route to review; they never silently correct
- Review queue ordered by a rule I can configure (lowest confidence first by default)
- Review UI: document on one side with the field's bbox highlighted, editable value on
  the other, keyboard-driven — reviewer speed is the product
- Every correction persisted with original value, corrected value, field, and source
- After correction, the record is re-validated before approval

**Gate 5:** Time a review pass over 10 documents and report seconds per document. Report
STP-rate against the Gate 4 baseline.

---

## Phase 6 — Export

- CSV and JSON export with a stable, documented column mapping
- Webhook delivery with retry, signing, and a delivery log
- Re-export of previously approved documents must be byte-identical
- Export respects schema version: a document extracted under v1 exports as v1

No third-party integrations in this phase. An accurate CSV beats an inaccurate ERP sync.

**Gate 6:** Export 20 approved documents; verify against the labelled set.

---

## Phase 7 — Hardening

- Adversarial tenant isolation across every route and API handler
- Corrupt, encrypted, password-protected and empty files fail with clear admin messages
- Per-tenant rate limits and a maximum file size
- Confirm no document content reaches unapproved third-party services or logs
- Backup and restore, including original files in object storage
- One-page runbook: deploy, roll back, reprocess a batch, rotate keys, add a schema field
- Cost per document reported in admin

**Gate 7:** List everything about this system you would not want a paying client to
discover on their own. Do not soften the list.

---

## Standing rules

- Report per-field accuracy, never a single average
- One change at a time when tuning; re-run eval after each
- No features that were not asked for
- No dependency without stating why an existing one will not do
- When something is not working, say so plainly rather than narrating progress

---

## Mid-build prompts

**A field is inaccurate:**
> Field `<NAME>` is at `<N>%`. Show me all failing cases with the parsed blocks around the
> expected location and what was extracted instead. Diagnose from that evidence before
> proposing a change. Is this a parsing failure, a grounding failure, or a prompt failure?
> Say which — the fix is different for each.

**Line items are wrong:**
> Show the parsed table structure for the 5 worst line-item cases alongside the expected
> rows. Determine whether the table detection or the row mapping is at fault before
> touching the prompt.

**Adding a document type:**
> Add `<TYPE>` as a second document type. It gets its own schema and its own eval labels.
> Identify what in the current pipeline is over-fitted to the first type and must be
> generalised — and what should stay type-specific rather than being forced into a shared
> abstraction.
