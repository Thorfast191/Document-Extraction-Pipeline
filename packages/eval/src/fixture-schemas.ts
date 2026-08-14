import type { FieldSpec } from "@dep/extract";

export type DocumentTypeKey = "invoice" | "purchase_order" | "receipt";

export interface FixtureEntry {
  documentType: DocumentTypeKey;
  file: string;
  mimeType: string;
}

export interface GroupedFieldSpec extends FieldSpec {
  /** Fields sharing a groupKey are extracted together in one LLM call — docs/PLAN.md §2. */
  groupKey: string;
  /** Confirmed must-never-be-wrong fields per docs/PLAN.md §0. */
  neverWrong?: boolean;
}

/** Field specs per docs/PLAN.md §2 extraction-grouping strategy. */
export const FIELD_SPECS: Record<DocumentTypeKey, GroupedFieldSpec[]> = {
  invoice: [
    { key: "invoice_number", label: "Invoice number", type: "STRING", groupKey: "identity_and_dates" },
    { key: "invoice_date", label: "Invoice date", type: "DATE", groupKey: "identity_and_dates" },
    { key: "due_date", label: "Due date", type: "DATE", groupKey: "identity_and_dates" },
    { key: "vendor_name", label: "Vendor name", type: "STRING", groupKey: "parties" },
    { key: "bill_to_name", label: "Bill-to / customer name", type: "STRING", groupKey: "parties" },
    { key: "subtotal", label: "Subtotal", type: "CURRENCY", groupKey: "monetary_summary" },
    { key: "tax_amount", label: "Tax amount", type: "CURRENCY", groupKey: "monetary_summary" },
    { key: "total_amount", label: "Total amount", type: "CURRENCY", groupKey: "monetary_summary", neverWrong: true },
  ],
  purchase_order: [
    { key: "po_number", label: "PO number", type: "STRING", groupKey: "identifiers", neverWrong: true },
    { key: "po_date", label: "PO date", type: "DATE", groupKey: "identifiers" },
    { key: "vendor_name", label: "Vendor name", type: "STRING", groupKey: "parties_and_addresses", neverWrong: true },
    { key: "buyer_name", label: "Buyer / agency name", type: "STRING", groupKey: "parties_and_addresses" },
    { key: "ship_to_address", label: "Ship-to address", type: "STRING", groupKey: "parties_and_addresses" },
    { key: "total_amount", label: "Total amount", type: "CURRENCY", groupKey: "commercial_terms" },
  ],
  receipt: [
    { key: "merchant_name", label: "Merchant name", type: "STRING", groupKey: "merchant_identity" },
    { key: "transaction_date", label: "Transaction date", type: "DATE", groupKey: "transaction_metadata" },
    { key: "receipt_number", label: "Receipt / transaction number", type: "STRING", groupKey: "transaction_metadata" },
    { key: "subtotal", label: "Subtotal", type: "CURRENCY", groupKey: "monetary_summary" },
    { key: "tax_amount", label: "Tax amount", type: "CURRENCY", groupKey: "monetary_summary" },
    { key: "total_amount", label: "Total amount", type: "CURRENCY", groupKey: "monetary_summary", neverWrong: true },
  ],
};

export const LINE_ITEM_FIELD_SPECS: Record<DocumentTypeKey, FieldSpec[]> = {
  invoice: [
    { key: "description", label: "Description", type: "STRING" },
    { key: "quantity", label: "Quantity", type: "NUMBER" },
    { key: "unit_price", label: "Unit price", type: "CURRENCY" },
    { key: "amount", label: "Line amount", type: "CURRENCY" },
  ],
  purchase_order: [
    { key: "description", label: "Description", type: "STRING" },
    { key: "quantity", label: "Quantity", type: "NUMBER" },
    { key: "unit_price", label: "Unit price", type: "CURRENCY" },
    { key: "amount", label: "Line amount", type: "CURRENCY" },
  ],
  receipt: [
    { key: "description", label: "Item", type: "STRING" },
    { key: "quantity", label: "Quantity", type: "NUMBER" },
    { key: "amount", label: "Line amount", type: "CURRENCY" },
  ],
};

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
};

export function mimeTypeForFile(filename: string): string {
  const ext = filename.slice(filename.lastIndexOf(".")).toLowerCase();
  const mime = MIME_BY_EXT[ext];
  if (!mime) throw new Error(`Unsupported fixture extension: ${ext}`);
  return mime;
}
