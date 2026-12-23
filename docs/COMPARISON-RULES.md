# When is a value counted as right?

**Draft, waiting for the owner's approval.** No accuracy number has been produced with these rules
yet. The code is `packages/eval/src/compare.ts`; its tests hold the examples below.

Every value gets one of these results:

| Result | Meaning |
|---|---|
| Right | The product read the same value as the person |
| Wrong | Both have a value, and they differ |
| Missed | It is on the invoice, but the product read nothing |
| Invented | It is not on the invoice, but the product read something |

Accuracy is right ÷ (right + wrong + missed + invented). A field that is not on the invoice and was
not read is left out, so empty fields cannot make the number look better.

## Amounts and quantities

The number must be exactly the same. There is no tolerance: 0.01 off is wrong.

| The person typed | The product read | Result | Why |
|---|---|---|---|
| 1,234.50 | $1234.5 | Right | Currency signs, thousands separators and end zeros do not matter |
| 1.234,50 | 1,234.50 | Right | European and English style mean the same number |
| Tk. 500.00 | 500 | Right | |
| 1.00 | 1.00 kg | Right | The unit is ignored |
| 100.00 | 100.01 | Wrong | |
| 5.00 | -5.00 | Wrong | A minus sign matters |

**What this does not catch:** a wrong currency. "$50" and "€50" count as the same, because the product
does not read the currency as a value of its own.

## Dates

It must be the same day, however it is written.

| The person picked | The product read | Result | Why |
|---|---|---|---|
| 20 January 2026 | 20/01/2026, Jan 20, 2026 or 20. Januar 2026 | Right | Same day |
| 3 April 2026 | 03/04/2026 | Right | It can mean 3 April. The product flags such a date for a person |
| 3 April 2026 | 04/03/2026 | Right | It can also mean 3 April, in day-last order |
| 3 April 2026 | 03.04.2026 | Right | With dots, the day always comes first |
| 4 March 2026 | 03.04.2026 | Wrong | |
| 20 January 2026 | 21/01/2026 | Wrong | |

The person picks the day from a calendar, so the correct answer is never in doubt.

## Names and descriptions

Capitals, extra spaces, dots and commas do not matter. Everything else does: "Acme, Inc." is
"ACME Inc", but "Acme" is not "Acme Ltd".

## Invoice numbers

Only capitals, spaces and a "#" in front do not matter. "INV-7" is not "INV7".

## Lines

Lines are paired in order, in the way that makes most values agree. A line counts as right only if
its description, quantity, unit price and amount are all right. Lines the product missed or invented
count against it.
