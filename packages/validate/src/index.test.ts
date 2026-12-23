import { describe, expect, it } from "vitest";
import { parseAmount, validateExtraction, type ValidatableExtraction } from "./index.js";

function base(overrides: Partial<ValidatableExtraction> = {}): ValidatableExtraction {
  return {
    documentTypeKey: "invoice",
    fields: {},
    lineItems: [],
    tableDetected: false,
    neverWrongFieldKeys: ["total_amount"],
    ...overrides,
  };
}

describe("checkNeverWrongPresence", () => {
  it("fails when a must-never-be-wrong field is missing", () => {
    const results = validateExtraction(base({ fields: { total_amount: null } }));
    const r = results.find((x) => x.ruleKey === "never_wrong_present:total_amount");
    expect(r?.status).toBe("FAIL");
    expect(r?.severity).toBe("ERROR");
  });

  it("passes when present", () => {
    const results = validateExtraction(base({ fields: { total_amount: "$100.00" } }));
    const r = results.find((x) => x.ruleKey === "never_wrong_present:total_amount");
    expect(r?.status).toBe("PASS");
  });
});

describe("parseAmount", () => {
  it.each([
    ["$1,234.50", 1234.5],
    ["€593,36", 593.36],
    ["1.234,50 €", 1234.5],
    ["1 234,50", 1234.5],
    ["1\u00a0234\u00a0567", 1234567],
    ["1'234.50 CHF", 1234.5],
    ["₹1,00,000.00", 100000],
    ["1,00,000", 100000],
    ["1.234.567", 1234567],
    ["1,234", 1234],
    ["0,125", 0.125],
    ["1,5", 1.5],
    ["Rs. 500.00", 500],
    ["Rs. 1,234.00", 1234],
    ["Tk.500", 500],
    ["RM9.00", 9],
    [".50", 0.5],
    ["1.00 kg", 1],
    ["2 x 5", 2],
    ["-5.00", -5],
    ["-$5.00", -5],
    ["$ -5.00", -5],
    ["5.00-", -5],
    ["(5.00)", -5],
    ["100.", 100],
  ])("reads %s as %d", (text, amount) => expect(parseAmount(text)).toBe(amount));

  it.each(["", "-", "free", "n/a", "Rs."])("finds no amount in %j", (text) => expect(parseAmount(text)).toBeNull());
});

describe("total above zero", () => {
  it.each([
    ["0.00", "FAIL"],
    ["-12.00", "FAIL"],
    ["0.01", "PASS"],
  ])("%s: %s", (total, status) => {
    const results = validateExtraction(base({ fields: { total_amount: total } }));
    expect(results.find((r) => r.ruleKey === "total_above_zero")?.status).toBe(status);
  });
});

describe("subtotal + tax = total", () => {
  it("passes for exact match", () => {
    const results = validateExtraction(
      base({ fields: { subtotal: "$262.90", tax_amount: "$16.94", total_amount: "$279.84" } }),
    );
    const r = results.find((x) => x.ruleKey === "subtotal_plus_tax_equals_total");
    expect(r?.status).toBe("PASS");
  });

  it("fails for a real mismatch", () => {
    const results = validateExtraction(
      base({ fields: { subtotal: "$100.00", tax_amount: "$10.00", total_amount: "$200.00" } }),
    );
    const r = results.find((x) => x.ruleKey === "subtotal_plus_tax_equals_total");
    expect(r?.status).toBe("FAIL");
    expect(r?.severity).toBe("ERROR");
  });

  it("tolerates Malaysia-style rounding to nearest 0.05", () => {
    const results = validateExtraction(
      base({
        documentTypeKey: "receipt",
        fields: { subtotal: "8.49", tax_amount: "0.51", total_amount: "9.00" },
      }),
    );
    const r = results.find((x) => x.ruleKey === "subtotal_plus_tax_equals_total");
    expect(r?.status).toBe("PASS");
  });

  it("is NOT_APPLICABLE when a required field is missing", () => {
    const results = validateExtraction(base({ fields: { subtotal: "$100.00", total_amount: "$110.00" } }));
    const r = results.find((x) => x.ruleKey === "subtotal_plus_tax_equals_total");
    expect(r?.status).toBe("NOT_APPLICABLE");
  });

  it("is skipped entirely for purchase orders (rarely has subtotal/tax fields)", () => {
    const results = validateExtraction(
      base({ documentTypeKey: "purchase_order", fields: { total_amount: "$100.00" } }),
    );
    expect(results.find((x) => x.ruleKey === "subtotal_plus_tax_equals_total")).toBeUndefined();
  });

  it("parses European decimal-comma amounts correctly", () => {
    const results = validateExtraction(
      base({ fields: { subtotal: "€593,36", tax_amount: "€124,61", total_amount: "€717,97" } }),
    );
    const r = results.find((x) => x.ruleKey === "subtotal_plus_tax_equals_total");
    expect(r?.status).toBe("PASS");
  });
});

describe("line items sum to reference", () => {
  it("is NOT_APPLICABLE when no table was detected", () => {
    const results = validateExtraction(base({ tableDetected: false }));
    const r = results.find((x) => x.ruleKey === "line_items_sum_to_reference");
    expect(r?.status).toBe("NOT_APPLICABLE");
  });

  it("is NOT_APPLICABLE when a table was detected but has zero rows", () => {
    const results = validateExtraction(base({ tableDetected: true, lineItems: [] }));
    const r = results.find((x) => x.ruleKey === "line_items_sum_to_reference");
    expect(r?.status).toBe("NOT_APPLICABLE");
  });

  it("passes when line items sum to subtotal", () => {
    const results = validateExtraction(
      base({
        tableDetected: true,
        fields: { subtotal: "150.00" },
        lineItems: [{ amount: "100.00" }, { amount: "50.00" }],
      }),
    );
    const r = results.find((x) => x.ruleKey === "line_items_sum_to_reference");
    expect(r?.status).toBe("PASS");
  });

  it("fails when line items do not sum to subtotal", () => {
    const results = validateExtraction(
      base({
        tableDetected: true,
        fields: { subtotal: "500.00" },
        lineItems: [{ amount: "100.00" }, { amount: "50.00" }],
      }),
    );
    const r = results.find((x) => x.ruleKey === "line_items_sum_to_reference");
    expect(r?.status).toBe("FAIL");
  });
});

describe("date ambiguity", () => {
  it("flags a genuinely ambiguous numeric date", () => {
    const results = validateExtraction(base({ fields: { invoice_date: "03/04/2023" } }));
    const r = results.find((x) => x.ruleKey === "date_ambiguous:invoice_date");
    expect(r?.status).toBe("FAIL");
    expect(r?.severity).toBe("WARNING");
  });

  it("does not flag an unambiguous numeric date", () => {
    const results = validateExtraction(base({ fields: { invoice_date: "20/10/2015" } }));
    expect(results.find((x) => x.ruleKey === "date_ambiguous:invoice_date")).toBeUndefined();
  });

  it("does not flag a spelled-out date", () => {
    const results = validateExtraction(base({ fields: { invoice_date: "7. Mai 2014" } }));
    expect(results.find((x) => x.ruleKey === "date_ambiguous:invoice_date")).toBeUndefined();
  });
});
