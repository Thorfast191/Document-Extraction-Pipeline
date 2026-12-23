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

const DAY = 86_400_000;

/** "3 hours ago". Needs no time zone, so the server can write it. */
export function ago(iso: string, now = Date.now()): string {
  const ms = now - Date.parse(iso);
  const times = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  if (ms < 60_000) return "just now";
  if (ms < 3_600_000) return times(Math.floor(ms / 60_000), "minute");
  if (ms < DAY) return times(Math.floor(ms / 3_600_000), "hour");
  if (ms < 30 * DAY) return times(Math.floor(ms / DAY), "day");
  return `on ${new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}`;
}

/** "2026-12" becomes "December 2026". */
export function monthName(month: string): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** Never rounded up to 100%, so that figure always means every one. */
export function partOf(part: number, whole: number): string {
  if (whole === 0) return "–";
  return `${part === whole ? 100 : Math.min(99, Math.round((part / whole) * 100))}%`;
}

/** Whole cents, but two digits that matter below a dollar: reading one invoice can cost $0.0021. */
export function dollars(amount: number): string {
  const digits = amount > 0 && amount < 1 ? { maximumSignificantDigits: 2 } : { minimumFractionDigits: 2 };
  return amount.toLocaleString("en-US", { style: "currency", currency: "USD", ...digits });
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
