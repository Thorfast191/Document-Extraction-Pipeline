/** Plain-English wording shared by the pages. Safe to use in the browser. */

export type StatusGroup = "reading" | "review" | "approved" | "failed";

const GROUPS: Record<StatusGroup, { label: string; statuses: string[] }> = {
  review: { label: "Needs review", statuses: ["NEEDS_REVIEW"] },
  reading: { label: "Reading", statuses: ["PAUSED", "UPLOADED", "PARSING", "PARSED", "EXTRACTING", "EXTRACTED", "VALIDATING"] },
  approved: { label: "Approved", statuses: ["APPROVED", "EXPORTED"] },
  failed: { label: "Could not read", statuses: ["FAILED"] },
};

export const STATUS_GROUPS = Object.keys(GROUPS) as StatusGroup[];

export function statusesIn(group: StatusGroup): string[] {
  return GROUPS[group].statuses;
}

export function statusGroup(status: string): StatusGroup {
  return STATUS_GROUPS.find((g) => GROUPS[g].statuses.includes(status)) ?? "reading";
}

export function statusLabel(status: string): string {
  return status === "PAUSED" ? "Paused" : groupLabel(statusGroup(status));
}

export function groupLabel(group: StatusGroup): string {
  return GROUPS[group].label;
}

interface Labelled {
  key: string;
  label: string;
}

/** Explains a failed check without rule names or codes. */
export function issueText(rule: string, fields: Labelled[]): string {
  const [name, key] = rule.split(":");
  const label = fields.find((f) => f.key === key)?.label ?? "A value";
  switch (name) {
    case "never_wrong_present":
      return `${label} is missing.`;
    case "total_above_zero":
      return "The total is zero or less.";
    case "subtotal_plus_tax_equals_total":
      return "Subtotal plus tax does not equal the total.";
    case "line_items_sum_to_reference":
      return "The line amounts do not add up to the invoice amount.";
    case "date_ambiguous":
      return `${label} could mean day/month or month/day. Check it against the document.`;
    default:
      return "One of the automatic checks failed.";
  }
}
