# Document Extraction Pipeline

Known document types in, structured records out, against a client-defined schema.
Every field is grounded in a source location, scored for confidence, validated, and
routed to human review when uncertain.

This is NOT a RAG system. There is no chat, no retrieval, no embeddings in the core path.
If a proposed design starts to look like semantic search, stop and re-read this file.

## Commands

```bash
pnpm dev              # Next.js dev server
pnpm typecheck        # tsc --noEmit (must pass before any commit)
pnpm lint
pnpm test             # vitest
pnpm e2e              # browser tests, after a build (docs/RUNBOOK.md)
pnpm label            # type in the correct answers for the sample invoices
pnpm eval             # per-field accuracy against the labelled set (--save writes docs/ACCURACY.md)
pnpm db:migrate
pnpm worker           # extraction job worker
pnpm company:create   # new company + owner invitation (there is no public sign-up)
pnpm admin:add        # let someone with an account open /admin (admin:remove takes it away)
```

Use `pnpm`. Never `npm` or `yarn`.

## Architecture

```
packages/parse       bytes -> pages, text blocks, tables, heading tree, BOUNDING BOXES
packages/schema      field definitions, types, validation rules, versioning
packages/extract     classify -> locate fields -> ground -> score confidence
packages/validate    type, format, cross-field arithmetic, reference lookups
packages/review      queue, corrections, audit trail
packages/export      CSV, JSON, webhook, integration adapters
packages/eval        per-field accuracy and straight-through-processing rate
packages/storage     customer files on disk, addressed by checked keys
apps/web             login, inbox, review UI, team settings, worker, monitor
deploy               Docker setup, backups, deploy and rollback (docs/SERVER.md)
```

Flow: upload -> parse -> classify document type -> load schema version -> extract fields
-> validate -> score -> auto-approve OR route to review -> export.

## The metric that matters

**Straight-through-processing rate**: the percentage of documents needing zero human
touch, at the client's required accuracy. This is what the client buys. Optimise for it
and report it everywhere.

Per-field accuracy is the diagnostic. Overall accuracy is a vanity number — a 95% average
hiding a 60% total-amount field is a failed product.

## Non-negotiable rules

- **Every extracted field carries a source location**: page plus bounding box. A field
  the reviewer cannot see highlighted in the document is not shippable.
- **Confidence is derived, not self-reported.** Never trust a model's stated confidence.
  Derive it from: does the value appear verbatim in the parsed text, do validations pass,
  does a second independent pass agree, is the field usually present for this doc type.
- **A human review path is mandatory**, not optional polish. Nobody buys unattended
  extraction for anything financial.
- **Never a single monolithic LLM call for the whole document.** Extract per field or per
  field group so failures are isolated, scoreable, and fixable.
- **Schemas are versioned.** Changing a schema must never mutate the meaning of records
  already extracted. Store `schema_version` on every extraction.
- **Line items are a separate problem from header fields.** Treat table extraction as its
  own path with its own accuracy target. Most real failures live here.
- **Every human correction is persisted** with the original value, the corrected value,
  and the source location. This is the training signal and the accuracy record.
- **No embeddings, no vector database, no chunking** unless a specific task provably
  requires it. Say why before adding one.

## Security rules

- The company and the user come **only** from the server-side session
  (`apps/web/lib/session.ts`). Never read `tenantId` or `correctedBy` from a URL, body or header.
- Every API route is wrapped in `authedRoute` and listed in `apps/web/app/api/attacks.test.ts`,
  which fails for a route that is missing. Every page calls `requirePageSession()`.
- `/api/admin` routes and `/admin` pages are for operators only (`{ operator: true }`, `session.isOperator`).
  They are the one place where a company id comes from the URL. They get counts and costs from
  `operator_company_usage`, and must never show or reach invoice data. The web app cannot make someone an operator.
- `@dep/db/admin` bypasses tenant isolation. Operator scripts and tests only, never the web app.
- `@dep/db/worker` hands out documents of every company. The worker only, never the web app.
- Never log invoice contents, field values or file names. Use `apps/web/lib/log.ts`.
- Never deploy, or change anything on a server, without the owner's approval for that step.

## Conventions

- TypeScript strict. No `any`. No non-null assertions without a comment.
- All LLM calls go through `packages/extract/src/client.ts`. Retries, timeouts, structured
  output schemas, and cost logging live there. Never call the provider SDK from a route.
- Structured output via tool use / JSON schema. Never parse free-form model prose.
- Prisma for relational access. Migrations additive; never edit an applied migration.
- Extraction jobs are idempotent and resumable. Reprocessing must replace, not duplicate.
- Errors are typed results across package boundaries, not thrown exceptions.

## Quality gates

Any change to `parse`, `extract`, or `validate` must:

1. Pass `pnpm typecheck` and `pnpm test`
2. Run `pnpm eval` and report per-field accuracy and STP-rate deltas
3. Not regress any individual field's accuracy by more than 2 points without justification

Never claim an accuracy improvement without eval numbers.

## Cost and latency

- Log tokens and cost per document; surface cost-per-document in admin
- Target: under 30s per document end to end for a typical 1-3 page document
- Batch field extraction where fields share context; do not make one call per field if
  they can be grouped safely

## What not to do

- Do not build integrations before the core is accurate. An accurate CSV beats an
  inaccurate QuickBooks sync.
- Do not add document types beyond the v1 type until v1 hits its accuracy target
- Do not scaffold unrequested features
- Do not write to `.env*` or `secrets/`
- Do not fill in labels from a model's output, and do not look at mistakes in held-back samples
- Do not send document content to any third-party service not explicitly approved here
