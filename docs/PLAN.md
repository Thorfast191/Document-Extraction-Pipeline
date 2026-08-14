# PLAN.md — Phase 1 Sample Analysis and Build Plan

Produced per `docs/BUILD-SPEC.md` Phase 1. **No implementation in this phase.** This document
is the Gate 1 deliverable and requires approval before Phase 2 (schema + skeleton) begins.

---

## 0. Scope decision and open assumptions

**v1 document types: invoices, purchase_orders, and receipts — all three, simultaneously.**

This is an explicit, confirmed override of `BUILD-SPEC.md`'s "one document type for v1" rule
and `CLAUDE.md`'s "do not add document types beyond v1 until v1 hits its accuracy target"
rule. Recorded here so the override is visible to anyone reading this plan later, not buried
in chat history.

The row-0 intake table in `BUILD-SPEC.md` ("Fill this in before anything else") is still
unfilled for several rows that are business facts I cannot derive from the fixtures. I've
proposed defaults below from the evidence available; **these need your confirmation or
correction before Gate 1 is considered passed**, because several feed directly into the
confidence thresholds and schema design in this plan.

| Field | Value | Status |
|---|---|---|
| v1 document types | invoices, purchase_orders, receipts | Confirmed |
| Who does this today | *Unknown — assumed an AP/finance clerk doing manual data entry* | Open, non-blocking (doesn't affect schema/skeleton) |
| Fields to extract | See §2 per-type field lists below | Derived from fixture analysis |
| Field that must never be wrong | **`total_amount`** for invoices and receipts. **`po_number` + `vendor_name`** for purchase orders (total is frequently absent/deferred in the PO fixtures — see §0.1) | **Confirmed** |
| Required accuracy | **95% on the must-never-be-wrong field(s), 90% on line items** | **Confirmed** |
| Where data goes afterwards | *Unknown — CLAUDE.md and BUILD-SPEC.md both say no integrations before core accuracy, so this only affects the export column mapping in Phase 6, not schema/skeleton work now* | Open, non-blocking |
| Volume | *Unknown* | Needed for Phase 7 rate-limiting design, not blocking Phase 2 |
| Languages / locales | See §0.2 below — derived directly from fixtures | Evidence-based, high confidence |

### 0.1 Purchase order fixtures are a weak sample

All 4 files in `fixtures/purchase_orders/` are **blank, unfilled templates**, not completed
transactional POs. Only two field instances in the entire set carry a real filled value
(`pa_emarketplace_sample_po.pdf`'s ship-to and bill-to boxes). Every date, amount, and
identifier field elsewhere is a blank line or placeholder.

Consequences for this plan:
- **No date format or currency format can be empirically confirmed for purchase orders.**
  The schema below stays deliberately generic (locale-tagged string + normalized value) for
  PO fields rather than assuming a format.
- Two of the four sample layouts (`dc_gov_sample_po.pdf`, `gpo_simplified_purchase_agreement.pdf`)
  are prose contracts with no line-item table and no bounded header fields at all — closer to
  a legal document than a form. Treating these as a distinct sub-type is covered in §2 and §7.
- **Confirmed: real, filled purchase orders will be sourced before Phase 4 (eval).**
  Machine-generated or synthetic labels aren't acceptable per BUILD-SPEC.md, and neither is
  designing validation thresholds against value formats that were never actually observed.
  This is a blocker for Phase 4, not for Phase 2 (schema/skeleton), since the schema itself
  stays format-agnostic for PO fields regardless.

### 0.2 Confirmed locale variation

- **Invoices**: English, Dutch, French, German. Currencies: USD, EUR (both `€` symbol and
  literal "EUR" text), INR (both `₹` symbol and "Rs" text prefix — two different conventions
  in two India-locale documents). Decimal separator is **not** predictable from language alone:
  `free_fiber.pdf` and `NetpresseInvoice.pdf` are both French invoices with opposite decimal
  conventions (period vs comma).
- **Purchase orders**: English only, USD only (all four are US government/agency issuers) —
  but see §0.1, this is unconfirmed by any filled value.
- **Receipts**: English with embedded Malay business/address terms, one Chinese-script line
  in one file. Currency is uniformly Malaysian Ringgit (RM). At least 3 distinct date formats
  observed within this single-country sample.

---

## 1. Fixture layout summary

Full per-field, per-layout detail is in the three analysis reports this plan was built from.
Headline findings that shape the schema and extraction design:

**Invoices** (11 files, 10 distinct visual layouts — only `coolblue1.pdf`/`coolblue2.pdf`
share a template): 7+ distinct date formats; fields like "Subtotal" appear multiple times on
one page with different values (`AzureInterior.pdf` — 3 occurrences, 3 different numbers);
vendor identity is frequently split between a brand/logo and a differently-named legal
invoicing entity; line-item tables range from 0 to 6 columns with no shared column-naming
vocabulary and include nested/grouped rows (bundle+component, category+subtotal).

**Purchase orders** (4 files, 4 distinct layouts, zero template reuse): 2 of 4 have no
line-item table or bounded header fields at all (prose contracts); the other 2 have tables of
4 and 8 columns respectively with no overlapping column names. See §0.1 for the sample-quality
caveat.

**Receipts** (12 files, ~6 layout families across 2 capture-quality populations): uniformly
RM currency, GST-era Malaysian retail receipts; "Total" label is reused for different values
within a single receipt in at least one case (`006`); one file (`009`, McDonald's) has no
unit-price column at all, only qty and line total; 4 of 12 files have real scan/photo
artifacts (skew, low contrast, torn edges, occlusions) that will stress OCR/parsing.

---

## 2. Field-extraction strategy (per type, grouped calls)

Per `CLAUDE.md`: never one monolithic call for the whole document; extract per field group so
failures are isolated, scoreable, and fixable. Groups below are chosen by **spatial
co-location** (cheap to cover in one context window) and **semantic coupling** (fields whose
values interact, e.g. arithmetically, benefit from shared context) — never by mixing
high-ambiguity fields with low-ambiguity ones, since a bad group drags a good field's
confidence down with it.

We never trust a model's own arithmetic or self-reported confidence, even within a grouped
call — `packages/validate` independently re-derives every cross-field check regardless of
what the extraction call produced.

### Invoices
1. **Identity & dates** — invoice number, invoice date, due date, PO reference. Usually
   co-located in a metadata list/box.
2. **Parties** — vendor name/address, bill-to name/address. Kept separate from group 1
   specifically because analysis found the highest ambiguity here (`AzureInterior.pdf`
   vendor-vs-customer positioning is genuinely confusable from layout alone) — isolating this
   group lets us apply a stricter validation ("must anchor to a labelled region") without
   penalizing unrelated fields.
3. **Monetary summary** — subtotal, tax rate/amount, total, currency. Grouped because these
   are arithmetically linked and usually visually co-located in a totals box; joint context
   lets the model see all label variants at once (this is the group most affected by "Subtotal"
   appearing 3x per document).
4. **Payment details** — payment terms, IBAN/bank details. Isolated because it's
   format-heavy and least consistently present (missing from 6+ of 11 fixtures); a hallucinated
   IBAN here should not affect confidence on totals or identity.
5. **Line items** — separate path entirely (§4).

### Purchase orders
0. **Layout classification (pre-step)** — given 2 of 4 sample layouts are prose contracts, not
   forms, extraction must first classify "tabular/form PO" vs "narrative/contract PO" before
   choosing a field strategy. **Confirmed: narrative POs route straight to review by default**
   rather than running through the same field-group extraction as tabular ones — attempting
   form-style extraction on prose contracts is unlikely to ground reliably, so this is treated
   as its own low-automation sub-strategy from the start rather than burning extraction calls
   on it. See §7 risk 2.
1. **Identifiers** — PO number, PO date, contract/reference number.
2. **Parties & addresses** — buyer name/address, vendor name/address, ship-to, bill-to. This is
   the highest-ambiguity group for this type (multiple differently-purposed addresses per
   document was the single most common finding); prompts must require the model to cite which
   label anchored each value, and confidence must weight the label-match signal heavily.
3. **Commercial terms** — payment terms, total amount, currency. Expected low confidence and
   review-heavy by default: total was fully resolved in 0 of 4 fixtures (always blank, deferred
   to a missing page, or expressed only as a not-to-exceed ceiling).
4. **Line items** — separate path (§4); must support "zero rows" as a valid outcome, not an
   extraction failure, since 2 of 4 layouts have no table at all.

### Receipts
1. **Merchant identity** — name, address, GST ID, phone.
2. **Transaction metadata** — date, time, receipt/transaction number, cashier.
3. **Monetary summary** — subtotal, tax rate/amount, total, currency, payment method. Grouped
   tightly for the same arithmetic-coupling reason as invoices. Because "Total"-labelled text
   was found reused for different values within one document (`006`), the prompt must ask the
   model to return *every* total-labelled candidate with its position, not just one value —
   final selection uses a deterministic rule (lowest position on page / boldest) applied in
   code, not left to the model to pick.
4. **Line items** — separate path (§4); must support a nullable `unit_price` (receipt `009` has
   qty + line total only, no unit price printed anywhere).

---

## 3. Confidence formula

Per `CLAUDE.md`: derived, never self-reported. Five signals, each scored 0–1:

| Signal | Weight | How it's computed |
|---|---|---|
| Verbatim match | 0.30 | 1.0 if the extracted value (or a normalized form — reformatted date, stripped currency symbol) appears in the parsed text blocks; 0.0 if not found anywhere in the document (hallucination signal) |
| Grounding quality | 0.25 | 1.0 if a bbox was attached and it falls in a plausible region for the field (e.g. a total should ground near a totals block, not mid-paragraph); 0.5 if grounded but in an implausible region; 0.0 if ungrounded |
| Validation pass rate | 0.25 | Fraction of applicable rules (type/format + cross-field arithmetic this field participates in) that passed. Failures on a "must never be wrong" field (§0) weight this signal to 0 outright, forcing review regardless of the other four signals |
| Second-pass agreement | 0.15 | Run a second, independently-framed extraction for the same field group; 1.0 if values agree after normalization, 0.5 if they diverge only by rounding, 0.0 on material disagreement |
| Presence-prior consistency | 0.05 | From `eval_labels` (once available) or this analysis as an interim prior: e.g. invoice due-date was present in only 6/11 samples, so a confidently-produced due-date on a document shaped like the ones where it's usually absent is a mild anomaly, not free credit |

**Thresholds:**
- `confidence >= 0.90` and `validation_pass_rate == 1.0` → auto-approve the field
- `0.60 <= confidence < 0.90`, or any failed validation on a must-never-be-wrong field →
  route to review
- `confidence < 0.60` → route to review, high priority (top of queue)

**Document-level STP gate**: a document auto-approves only if every must-never-be-wrong field
individually clears a stricter bar (`>= 0.95`), no cross-field validation failed, and the
field-level average is `>= 0.90`. Otherwise the whole document routes to review, even though
review itself still operates per-field. Rationale: a wrong total is worse than a wrong
receipt number, so the gate that decides "no human touch" must be dominated by the field the
client actually cares about, not an average that a dozen low-stakes fields can drag up.

These weights and thresholds are a starting hypothesis, not tuned — Phase 4's baseline eval is
where they get corrected against real per-field numbers, per BUILD-SPEC.md's "tune nothing
yet" instruction for Gate 4.

---

## 4. Line-item strategy (separate from header fields)

- Table detection itself is a Phase 3 (`parse`) concern. At the schema level, line items are
  **not** a fixed-column table — `extraction_line_item_values` stores one row per
  `(line_item_id, field_id)` because column count and naming vary heavily even within one
  type (PO tables ranged 0/4/8 columns with no shared vocabulary; invoice tables ranged
  0–6 columns).
- **Continuation across pages** (`QualityHosting.pdf`'s table splits across 2 pages, same
  columns): handled by each row carrying its own `page_id`/bbox — a continued table is just
  more rows on a later page, no special-case needed.
- **Nested/grouped rows** (`coolblue2.pdf` bundle + unpriced components,
  `AzureInterior.pdf` category-grouped subtotal rows): a nullable self-referencing
  `parent_line_item_id` plus a `row_kind` enum (`item` / `subtotal` / `bundle_component`) so
  subtotal and component rows are captured without corrupting the flat sum used for
  arithmetic validation — only `row_kind = 'item'` rows are summed against the document
  subtotal.
- **No table at all** (2 of 4 PO layouts; `AmazonWebServices.pdf`'s non-tabular charge rows):
  zero line items is a valid, non-erroneous outcome. The "line items sum to subtotal"
  validation is *skipped*, not failed, when zero rows were extracted **and** `parse` found no
  table-shaped region — that combination distinguishes "no line items exist" from "table
  detection failed," which must never be silently conflated.
- **Missing unit price** (receipt `009`): `unit_price` nullable; the qty × unit_price =
  line_total per-row check is skipped when null, but the sum(line_total) vs subtotal check
  still runs.

Line items get their own accuracy target in eval, tracked separately from header fields, per
`CLAUDE.md`.

---

## 5. Validation rules (including cross-field arithmetic)

**Common to all types:**
- Locale-aware date/number parsing that does **not** assume locale from language — evidence
  above shows two French invoices with opposite decimal conventions. Where a numeric value is
  ambiguous under more than one locale interpretation (e.g. a date like `03/04/2023`),
  validation must flag the ambiguity rather than silently pick one, and confidence for that
  field is capped below the auto-approve threshold.
- Currency symbol/code normalization to ISO 4217 (handles both `€`/"EUR" text and `₹`/"Rs"
  text conventions observed in the invoice set).
- No negative totals unless a credit-note pattern is detected (`coolblue1.pdf` has a genuine
  negative adjustment line — this must be a recognized pattern, not a blanket rejection).

**Invoices:** `subtotal + tax = total` within a small rounding tolerance (0.01–0.02, since no
consistent rounding convention was observed); where per-line tax exists,
`sum(line_amount) ≈ subtotal`; where no tax fields are present at all (`QualityHosting.pdf`
explicitly states "Ohne MwSt."), a detected "no VAT" text pattern makes 0%-tax a valid,
passing state rather than a missing-field failure.

**Purchase orders:** `sum(line items) = total` applies only when a table was actually
detected (see §4); when a document is classified as narrative/contract-style with no table or
total, the validation state is explicitly `not_applicable`, distinct from both pass and fail —
this needs its own modeled state, not a forced pass or fail.

**Receipts:** `subtotal + tax = total` accounting for Malaysia's rounding-to-nearest-0.05
adjustment line (present in `000`/`002`/`004` as "Rounded Total"/"TOTAL ROUNDED") — the
rounding delta is validated as an expected, bounded adjustment, not an arithmetic mismatch.
Where a "Total Qty" field is present (`003`, `006`, `008`, `011`), cross-check against
`sum(line qty)`. GST tax-code/rate contradictions (receipt `003`'s "SR" code paired with a 0%
rate) are a hard validation failure requiring review, never a silent accept.

---

## 6. Package boundaries and public exports

Following the existing skeleton in `CLAUDE.md` — `parse / schema / extract / validate /
review / export / eval`, `apps/web`. Conceptual public surface for each (Phase 2 turns these
into typed interfaces that throw "not implemented"; no bodies yet):

- **parse** — `parseDocument(file) -> ParsedDocument { pages, blocks, tables }`. Deterministic,
  stable block ids across reprocessing of the same file.
- **schema** — schema CRUD + versioning: `getActiveSchemaVersion(tenantId, documentTypeId)`,
  `resolveSchemaVersion(schemaVersionId)`, typed field definitions per document type.
- **extract** — `classifyDocument`, `extractFieldGroup`, `extractLineItems`, `groundValue`,
  `scoreConfidence`, orchestrated by a job runner. Depends on `parse` + `schema` only.
- **validate** — `validateExtraction(extraction, schemaVersion) -> ValidationResult[]`. Pure
  functions, no side effects, typed rule registry per document type. Depends on `schema` only.
- **review** — queue operations, correction recording, triggers re-validation after every
  correction. Depends on `validate` + `schema`.
- **export** — CSV/JSON/webhook adapters, column mapping keyed off `schema_version` for
  stability. Depends on `schema`.
- **eval** — `runEval(fixtureSet) -> PerFieldReport`, reads `eval_labels` directly, compares
  against `extract` + `validate` output shapes.
- **apps/web** — upload, review UI, schema editor, admin. Consumes package public exports
  only; no business logic duplicated in routes.

Rule: no package reaches into another's internals — only its public index exports.

---

## 7. Three highest technical risks

**1. Locale/format ambiguity silently produces wrong values at high confidence.**
Numeric dates (`03/04/2023`) are genuinely ambiguous between DD/MM and MM/DD without
locale metadata, and decimal convention isn't predictable from language (two French invoices,
opposite conventions). *De-risk in week one:* build multi-signal locale detection into `parse`
(currency symbols, address country, multiple date instances cross-checked against each other)
rather than assuming locale from declared language, and make the verbatim-match confidence
signal explicitly penalize any value ambiguous under more than one locale interpretation,
forcing it to review instead of guessing.

**2. Multi-type v1 dilutes accuracy investment and can hide a failing type behind a blended
metric.** Three very different document families (retail invoice grids, prose government
contracts, POS receipts) need distinct extraction prompts, validation rules, and eval labels;
a blended STP-rate is exactly the "vanity number" trap `CLAUDE.md` warns about for per-field
accuracy, just one level up. *De-risk in week one:* report STP-rate **per document type** from
the first eval run, never blended, and treat "narrative/contract-style PO" as its own
sub-strategy (route to review by default, per §2) rather than forcing it through the same
tabular pipeline as the two form-shaped PO layouts.

**3. Visually duplicated/ambiguous fields risk non-deterministic grounding across
reprocessing runs.** "Subtotal" appears 3x with 3 different values on one invoice page; "Total
Sales" is reused for two different rows on one receipt. If grounding search order isn't fixed,
reprocessing the same document could ground a field to a different bbox each run, breaking the
idempotent/resumable requirement in `CLAUDE.md` (reprocessing must *replace*, not produce a
different result each time). *De-risk in week one:* make grounding deterministic by
construction — a fixed, documented priority order (e.g. nearest labelled anchor below the
line-item table, ties broken by lowest position on page), not "first model-suggested match" —
and add a regression test asserting the same bbox is produced on repeated extraction runs of
`AzureInterior.pdf` and receipt `006` specifically, since those are the two fixtures that
demonstrate the failure mode.

---

## Gate 1 — resolved

All open questions have been confirmed:

1. Must-never-be-wrong field: `total_amount` (invoices, receipts); `po_number` + `vendor_name`
   (purchase orders).
2. Required accuracy: 95% on must-never-be-wrong field(s), 90% on line items.
3. Real filled purchase orders will be sourced before Phase 4 (eval) — not a blocker for
   Phase 2.
4. Narrative/contract-style PO layouts route straight to review by default rather than
   attempting form-style extraction.

Still open, non-blocking for Phase 2: who does this today, where exported data goes, and
expected document volume. These affect Phase 6/7 work, not schema or package skeleton.

**Gate 1 passed.** Ready to proceed to Phase 2 (schema and skeleton) pending your go-ahead.
