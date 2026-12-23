import { parseAmount } from "@dep/validate";

/**
 * When does a value the product read count as right? The rules in plain English
 * are in docs/COMPARISON-RULES.md. Change both together.
 *
 *   right     same value
 *   wrong     both have a value, and they differ
 *   missed    it is on the invoice, but nothing was read
 *   invented  it is not on the invoice, but something was read
 *   blank     not on the invoice and nothing read. Never counted, so it cannot flatter the result
 */
export type Verdict = "right" | "wrong" | "missed" | "invented" | "blank";

export interface ComparedField {
  key: string;
  type: string;
}

export function compareValue(field: ComparedField, truth: string | null | undefined, read: string | null | undefined): Verdict {
  const expected = truth?.trim() || null;
  const actual = read?.trim() || null;
  if (!expected) return actual ? "invented" : "blank";
  if (!actual) return "missed";
  return same(field, expected, actual) ? "right" : "wrong";
}

function same(field: ComparedField, expected: string, actual: string): boolean {
  switch (field.type) {
    case "CURRENCY":
    case "NUMBER": {
      const [a, b] = [parseAmount(expected), parseAmount(actual)];
      return a === null || b === null ? plain(expected) === plain(actual) : a === b;
    }
    case "DATE": {
      const days = possibleDays(actual);
      return possibleDays(expected).some((day) => days.includes(day));
    }
    default:
      return field.key === "invoice_number" ? reference(expected) === reference(actual) : plain(expected) === plain(actual);
  }
}

/** Names and descriptions: capitals, spacing, dots and commas do not matter. "Acme" is still not "Acme Ltd". */
function plain(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[.,]/g, "").replace(/\s+/g, " ").trim();
}

/** Invoice numbers: only capitals, spaces and a leading "#" do not matter. */
function reference(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, "").replace(/^#/, "");
}

/** Every calendar day a printed date can mean, as YYYY-MM-DD. "03/04/2026" can mean two. */
export function possibleDays(text: string): string[] {
  const t = text.normalize("NFKC").toLowerCase();
  const found = new Set<string>();
  const add = (year: string, month: number, day: string) => {
    const y = Number(year.length === 2 ? `20${year}` : year);
    const date = new Date(Date.UTC(y, month - 1, Number(day)));
    if (date.getUTCMonth() === month - 1 && date.getUTCDate() === Number(day)) found.add(date.toISOString().slice(0, 10));
  };

  const yearFirst = /(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(t);
  if (yearFirst) {
    add(yearFirst[1] ?? "", Number(yearFirst[2]), yearFirst[3] ?? "");
    return [...found];
  }
  const numbers = /(?<!\d)(\d{1,2})([-/. ])(\d{1,2})\2(\d{4}|\d{2})(?!\d)/.exec(t);
  if (numbers) {
    const [, first = "", separator, second = "", year = ""] = numbers;
    add(year, Number(second), first);
    if (separator !== ".") add(year, Number(first), second); // nobody writes month.day.year
    return [...found];
  }
  const dayFirst = /(?<!\d)(\d{1,2})(?:st|nd|rd|th|er)?[\s./-]*(?:de |of )?(\p{L}{3,})[\s.,/-]*(?:de )?(\d{4}|\d{2})(?!\d)/u.exec(t);
  const monthFirst = /(\p{L}{3,})[\s.-]*(\d{1,2})(?:st|nd|rd|th)?[\s,.-]+(\d{4}|\d{2})(?!\d)/u.exec(t);
  for (const month of dayFirst ? monthsNamed(dayFirst[2] ?? "") : []) add(dayFirst?.[3] ?? "", month, dayFirst?.[1] ?? "");
  if (found.size === 0) {
    for (const month of monthFirst ? monthsNamed(monthFirst[1] ?? "") : []) add(monthFirst?.[3] ?? "", month, monthFirst?.[2] ?? "");
  }
  return [...found];
}

const simple = (word: string) => word.normalize("NFD").replace(/[\p{M}.]/gu, "").toLowerCase();

const MONTHS = Array.from({ length: 12 }, (_, i) =>
  ["en", "fr", "de", "nl", "es", "it", "pt"].flatMap((locale) =>
    (["long", "short"] as const).map((month) =>
      simple(new Intl.DateTimeFormat(locale, { month, timeZone: "UTC" }).format(new Date(Date.UTC(2026, i, 15)))),
    ),
  ),
);

/** Months whose name starts with this word, in the languages of the samples. */
function monthsNamed(word: string): number[] {
  const start = simple(word);
  const exact = MONTHS.flatMap((names, i) => (names.includes(start) ? [i + 1] : []));
  return exact.length > 0 ? exact : MONTHS.flatMap((names, i) => (names.some((n) => n.startsWith(start)) ? [i + 1] : []));
}

export type Row = Record<string, string | null>;

export interface RowComparison {
  /** One entry per line on the invoice or invented by the reader. */
  lines: Array<"right" | "wrong" | "missed" | "invented">;
  /** Every cell of those lines. */
  cells: Array<{ key: string; verdict: Verdict }>;
}

/** Pairs the lines in order, in the way that makes the most cells agree, then compares each pair. */
export function compareRows(fields: ComparedField[], truth: Row[], read: Row[]): RowComparison {
  const cellsOf = (a: Row | undefined, b: Row | undefined) =>
    fields.map((f) => ({ key: f.key, verdict: compareValue(f, a?.[f.key], b?.[f.key]) }));
  const score = (a: Row | undefined, b: Row | undefined) => cellsOf(a, b).filter((c) => c.verdict === "right").length;

  // best[i][j]: the most cells that can agree between truth from line i on and read from line j on.
  const best = Array.from({ length: truth.length + 1 }, () => new Array<number>(read.length + 1).fill(0));
  const at = (i: number, j: number) => best[i]?.[j] ?? 0;
  for (let i = truth.length - 1; i >= 0; i--) {
    for (let j = read.length - 1; j >= 0; j--) {
      const row = best[i];
      if (row) row[j] = Math.max(at(i + 1, j), at(i, j + 1), score(truth[i], read[j]) + at(i + 1, j + 1));
    }
  }

  const result: RowComparison = { lines: [], cells: [] };
  let i = 0;
  let j = 0;
  while (i < truth.length || j < read.length) {
    const paired = i < truth.length && j < read.length ? score(truth[i], read[j]) : 0;
    if (paired > 0 && at(i, j) === paired + at(i + 1, j + 1)) {
      const cells = cellsOf(truth[i++], read[j++]);
      result.cells.push(...cells);
      result.lines.push(cells.every((c) => c.verdict === "right" || c.verdict === "blank") ? "right" : "wrong");
    } else if (i < truth.length && (j >= read.length || at(i, j) === at(i + 1, j))) {
      result.cells.push(...cellsOf(truth[i++], undefined));
      result.lines.push("missed");
    } else {
      result.cells.push(...cellsOf(undefined, read[j++]));
      result.lines.push("invented");
    }
  }
  return result;
}
