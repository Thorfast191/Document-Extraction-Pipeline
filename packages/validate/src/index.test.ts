import { describe, expect, it } from "vitest";
import { validateExtraction, type ValidatableExtraction } from "./index.js";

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
