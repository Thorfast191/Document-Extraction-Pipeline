# Choosing the AI provider

Prices and terms read from the providers' own pages on 2026-12-23. **Not chosen yet.** Until
then the app uses a local model (Ollama), and no invoice leaves the machine.

|  | Anthropic (Claude) | Google (Gemini API, paid tier) |
|---|---|---|
| Model for this job | Haiku 5.5, or Sonnet 5.6 | Gemini 3.8 Flash |
| Price per million tokens, in / out | Haiku $0.10 / $0.50 (prompts up to 100K tokens). Sonnet $2 / $10 | $0.75 / $3.75, rising to $1.50 / $7.50 on 2027-01-01 |
| Estimated cost, 1-page invoice | Haiku $0.002, Sonnet $0.05 | $0.015, then $0.03 |
| Trains on your data | No | No |
| Keeps your data | Deleted within 30 days. Flagged content up to 2 years | Logs kept "for a limited period" |
| Where it is stored | United States | Any country where Google has facilities |
| Works from Bangladesh | Yes | Yes |
| Built and tested here | Yes, against a fake server | No |

**The costs are estimates**, not measurements: 4 model calls per invoice, the average page image
size of the 11 samples, and 600 tokens of answer per call. Real costs are recorded per call once
a model is in use.

**Accuracy is unknown for all of them.** It gets measured in Phase 4, on labelled invoices.

**Suggestion:** start with Claude Haiku 5.5. It is the cheapest here, and its data terms are the
clearest. If Phase 4 shows it misses the targets, moving to Sonnet 5.6 is one setting.

## Cost of reading every page

Fields on page 2 and later used to be missed. Now every page is read, up to 20.

| | 1 page | Each extra page | 20 pages |
|---|---|---|---|
| Haiku 5.5 | $0.002 | + $0.001 | $0.02 |
| Sonnet 5.6 | $0.05 | + $0.02 | $0.45 |

## Turning it on

1. Record the choice, and the data terms above, in `CLAUDE.md`.
2. Create a key in the provider's console. Set a monthly spending cap there too: it is the
   backstop if anything here goes wrong.
3. Set `LLM_PROVIDER`, `EXTRACT_MODEL`, the key and both limits (see `.env.example`).
4. Leave `HOSTED_AI_DOCUMENTS` empty. Only files identical to those in `fixtures/` are sent.
   Setting it to `all` allows customer files, and waits for the go-live gate in Phase 6.

## What protects the bill

- A limit per company and one for the whole system, per calendar month (UTC). When one is
  reached, new invoices wait as "Paused" and are read when there is room again.
- Limits are checked before each invoice, so the last one can pass the limit by its own cost.
- Failed calls count when the provider reports their usage. A call that timed out may be billed
  without us knowing.
- Spending records stay when documents or companies are deleted.
- Only errors that can pass by themselves are retried, at most twice.
