export type ValidationStatus = "PASS" | "FAIL" | "NOT_APPLICABLE";
export type ValidationSeverity = "INFO" | "WARNING" | "ERROR";

export interface ValidationResult {
  ruleKey: string;
  status: ValidationStatus;
  severity: ValidationSeverity;
  message: string | null;
  relatedFieldKeys: string[];
}

export type ValidatableDocumentType = "invoice" | "purchase_order" | "receipt";

export interface ValidatableLineItem {
  amount?: string | null;
  [key: string]: string | null | undefined;
}

export interface ValidatableExtraction {
  documentTypeKey: ValidatableDocumentType;
  fields: Record<string, string | null>;
  lineItems: ValidatableLineItem[];
  /**
   * Did Phase 3 parsing detect a table-shaped region at all? Distinguishes
   * "no line items exist" from "table detection failed" — docs/PLAN.md §4.
   */
  tableDetected: boolean;
  /** Confirmed must-never-be-wrong fields for this document type — docs/PLAN.md §0. */
  neverWrongFieldKeys: string[];
}

/** Max allowed arithmetic drift: covers float slop plus Malaysia-style rounding-to-nearest-0.05 receipts (docs/PLAN.md §5). */
const ARITHMETIC_TOLERANCE = 0.03;

/**
 * Pure — no side effects, no DB access. Rule registry per document type
 * (docs/PLAN.md §5): type/format checks, cross-field arithmetic, and a
 * NOT_APPLICABLE state for rules that don't apply to a given layout.
 * Validation failures lower confidence and route to review; they never
 * silently correct (CLAUDE.md).
 */
export function validateExtraction(extraction: ValidatableExtraction): ValidationResult[] {
  return [
    ...checkNeverWrongPresence(extraction),
    ...checkTotalAboveZero(extraction),
    ...checkSubtotalTaxTotal(extraction),
    ...checkLineItemsSumToReference(extraction),
    ...checkDateAmbiguity(extraction),
  ];
}

function checkNeverWrongPresence(extraction: ValidatableExtraction): ValidationResult[] {
  return extraction.neverWrongFieldKeys.map((key) => {
    const value = extraction.fields[key];
    const present = value !== null && value !== undefined && value.trim() !== "";
    return {
      ruleKey: `never_wrong_present:${key}`,
      status: present ? "PASS" : "FAIL",
      severity: "ERROR",
      message: present ? null : `${key} is a must-never-be-wrong field but was not extracted.`,
      relatedFieldKeys: [key],
    };
  });
}

/**
 * Nobody sends an invoice for nothing, but a credit note, a paid invoice or a
 * misread one can say 0 or less. All of those deserve a look.
 */
function checkTotalAboveZero(extraction: ValidatableExtraction): ValidationResult[] {
  const total = parseAmount(extraction.fields.total_amount ?? null);
  if (total === null) return [];
  return [
    {
      ruleKey: "total_above_zero",
      status: total > 0 ? "PASS" : "FAIL",
      severity: total > 0 ? "INFO" : "WARNING",
      message: total > 0 ? null : `The total is ${total}.`,
      relatedFieldKeys: ["total_amount"],
    },
  ];
}

function checkSubtotalTaxTotal(extraction: ValidatableExtraction): ValidationResult[] {
  const ruleKey = "subtotal_plus_tax_equals_total";
  // Purchase order fixtures rarely expose subtotal/tax as distinct fields
  // (docs/PLAN.md §0.1) — the commercial_terms group only extracts total.
  if (extraction.documentTypeKey === "purchase_order") return [];

  const subtotal = parseAmount(extraction.fields.subtotal ?? null);
  const tax = parseAmount(extraction.fields.tax_amount ?? null);
  const total = parseAmount(extraction.fields.total_amount ?? null);

  if (subtotal === null || tax === null || total === null) {
    return [
      {
        ruleKey,
        status: "NOT_APPLICABLE",
        severity: "INFO",
        message: "One or more of subtotal/tax_amount/total_amount was not extracted; arithmetic check skipped.",
        relatedFieldKeys: ["subtotal", "tax_amount", "total_amount"],
      },
    ];
  }

  const expected = subtotal + tax;
  const diff = Math.abs(expected - total);
  const pass = diff <= ARITHMETIC_TOLERANCE;
  return [
    {
      ruleKey,
      status: pass ? "PASS" : "FAIL",
      severity: pass ? "INFO" : "ERROR",
      message: pass
        ? null
        : `subtotal (${subtotal}) + tax (${tax}) = ${expected.toFixed(2)}, but total is ${total} (diff ${diff.toFixed(2)})`,
      relatedFieldKeys: ["subtotal", "tax_amount", "total_amount"],
    },
  ];
}

function checkLineItemsSumToReference(extraction: ValidatableExtraction): ValidationResult[] {
  const ruleKey = "line_items_sum_to_reference";

  if (!extraction.tableDetected) {
    return [
      {
        ruleKey,
        status: "NOT_APPLICABLE",
        severity: "INFO",
        message: "No line-item table was detected for this document — not a failure, nothing to check (docs/PLAN.md §4).",
        relatedFieldKeys: [],
      },
    ];
  }
  if (extraction.lineItems.length === 0) {
    return [
      {
        ruleKey,
        status: "NOT_APPLICABLE",
        severity: "INFO",
        message: "A table was detected but no line items were extracted from it.",
        relatedFieldKeys: [],
      },
    ];
  }

  const amounts = extraction.lineItems.map((li) => parseAmount(li.amount ?? null));
  if (amounts.some((a) => a === null)) {
    return [
      {
        ruleKey,
        status: "NOT_APPLICABLE",
        severity: "INFO",
        message: "One or more line items has an unparsable amount; sum check skipped.",
        relatedFieldKeys: [],
      },
    ];
  }

  const sum = amounts.reduce((a, b) => (a ?? 0) + (b ?? 0), 0) ?? 0;
  const referenceKey = extraction.fields.subtotal != null ? "subtotal" : "total_amount";
  const reference = parseAmount(extraction.fields[referenceKey] ?? null);

  if (reference === null) {
    return [
      {
        ruleKey,
        status: "NOT_APPLICABLE",
        severity: "INFO",
        message: `${referenceKey} was not extracted; cannot compare against the line-item sum.`,
        relatedFieldKeys: [referenceKey],
      },
    ];
  }

  const diff = Math.abs(sum - reference);
  const pass = diff <= ARITHMETIC_TOLERANCE;
  return [
    {
      ruleKey,
      status: pass ? "PASS" : "FAIL",
      severity: pass ? "INFO" : "ERROR",
      message: pass
        ? null
        : `sum(line item amounts) = ${sum.toFixed(2)}, but ${referenceKey} is ${reference} (diff ${diff.toFixed(2)})`,
      relatedFieldKeys: [referenceKey],
    },
  ];
}

/**
 * Numeric dates like "03/04/2023" are genuinely ambiguous between MM/DD and
 * DD/MM without locale metadata — evidence in docs/PLAN.md §1 shows two
 * French invoices in the same fixture set using opposite decimal/date
 * conventions, so locale cannot be inferred from language. This flags the
 * ambiguity as a WARNING rather than silently picking an interpretation.
 */
function checkDateAmbiguity(extraction: ValidatableExtraction): ValidationResult[] {
  const results: ValidationResult[] = [];
  for (const [key, value] of Object.entries(extraction.fields)) {
    if (!value || !/date/i.test(key)) continue;
    const interpretations = ambiguousNumericDateInterpretations(value);
    if (interpretations.length > 1) {
      results.push({
        ruleKey: `date_ambiguous:${key}`,
        status: "FAIL",
        severity: "WARNING",
        message: `"${value}" is ambiguous under more than one date format (${interpretations.join(" vs ")}) — cannot assume a locale.`,
        relatedFieldKeys: [key],
      });
    }
  }
  return results;
}

function ambiguousNumericDateInterpretations(value: string): string[] {
  const match = /^(\d{1,2})[/-](\d{1,2})[/-]\d{2,4}$/.exec(value.trim());
  if (!match) return [];
  const numA = Number(match[1]);
  const numB = Number(match[2]);
  if (numA === numB || numA > 12 || numB > 12) return [];
  return ["MM/DD/YYYY", "DD/MM/YYYY"];
}

/**
 * Reads a printed amount or quantity. Ignores currency and units, and works out
 * from the position which separator is the decimal point, because one country's
 * invoices use both styles ("€24.99" and "€593,36" are both in fixtures/).
 */
export function parseAmount(value: string | null): number | null {
  if (value === null) return null;
  // A dot right after a letter belongs to the currency: "Rs. 500.00", "Tk.500".
  const match = /(?:(?<!\p{L})[.,])?\d(?:[\d.,'’]|[ \u00a0\u202f](?=\d{3}(?!\d)))*/u.exec(value);
  if (!match) return null;
  let digits = match[0].replace(/['’\s]/g, "").replace(/[.,]+$/, "");

  const lastComma = digits.lastIndexOf(",");
  const lastDot = digits.lastIndexOf(".");
  if (lastComma > -1 && lastDot > -1) {
    digits = lastComma > lastDot ? digits.replace(/\./g, "").replace(",", ".") : digits.replace(/,/g, "");
  } else if (/([.,]).*\1/.test(digits)) {
    digits = digits.replace(/[.,]/g, ""); // the same separator twice: "1.234.567", "1,00,000"
  } else if (lastComma > -1) {
    digits = /^[1-9]\d{0,2},\d{3}$/.test(digits) ? digits.replace(",", "") : digits.replace(",", ".");
  }

  const before = value.slice(0, match.index);
  const after = value.slice(match.index + match[0].length);
  const negative = /[-−]\s*[^\p{L}\d]*$/u.test(before) || /^[-−]\s*$/.test(after) || /^\s*\(.*\)\s*$/.test(value);
  const number = Number.parseFloat(digits);
  return Number.isFinite(number) ? (negative ? -number : number) : null;
}
