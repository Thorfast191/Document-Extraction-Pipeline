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

function checkSubtotalTaxTotal(extraction: ValidatableExtraction): ValidationResult[] {
  const ruleKey = "subtotal_plus_tax_equals_total";
  // Purchase order fixtures rarely expose subtotal/tax as distinct fields
  // (docs/PLAN.md §0.1) — the commercial_terms group only extracts total.
  if (extraction.documentTypeKey === "purchase_order") return [];

  const subtotal = parseMoney(extraction.fields.subtotal ?? null);
  const tax = parseMoney(extraction.fields.tax_amount ?? null);
  const total = parseMoney(extraction.fields.total_amount ?? null);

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

  const amounts = extraction.lineItems.map((li) => parseMoney(li.amount ?? null));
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
  const reference = parseMoney(extraction.fields[referenceKey] ?? null);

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
 * Locale-agnostic money parsing: strips currency symbols/text, then infers
 * which separator is the decimal point from position rather than assuming
 * a locale (docs/PLAN.md §5 — "€24.99" and "€593,36" are both real values
 * in the fixture set, from documents in the same currency).
 */
function parseMoney(value: string | null): number | null {
  if (value === null) return null;
  const cleaned = value.replace(/[^0-9.,-]/g, "");
  if (cleaned === "" || cleaned === "-") return null;

  const lastComma = cleaned.lastIndexOf(",");
  const lastDot = cleaned.lastIndexOf(".");
  let normalized = cleaned;

  if (lastComma > -1 && lastDot > -1) {
    normalized =
      lastComma > lastDot
        ? cleaned.replace(/\./g, "").replace(",", ".")
        : cleaned.replace(/,/g, "");
  } else if (lastComma > -1) {
    const digitsAfterComma = cleaned.length - lastComma - 1;
    normalized = digitsAfterComma === 2 ? cleaned.replace(",", ".") : cleaned.replace(/,/g, "");
  }

  const num = Number.parseFloat(normalized);
  return Number.isFinite(num) ? num : null;
}
