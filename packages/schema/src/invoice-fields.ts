import type { FieldDefinitionInput } from "./index.js";

/** What is read from every invoice. New companies start with this as schema version 1. */
export const INVOICE_FIELDS: FieldDefinitionInput[] = [
  { key: "invoice_number", label: "Invoice number", type: "STRING", groupKey: "identity_and_dates", required: true },
  { key: "invoice_date", label: "Invoice date", type: "DATE", groupKey: "identity_and_dates", required: true },
  { key: "due_date", label: "Due date", type: "DATE", groupKey: "identity_and_dates" },
  { key: "vendor_name", label: "Vendor name", type: "STRING", groupKey: "parties", required: true },
  { key: "bill_to_name", label: "Billed to", type: "STRING", groupKey: "parties" },
  { key: "subtotal", label: "Subtotal", type: "CURRENCY", groupKey: "monetary_summary" },
  { key: "tax_amount", label: "Tax", type: "CURRENCY", groupKey: "monetary_summary" },
  { key: "total_amount", label: "Total", type: "CURRENCY", groupKey: "monetary_summary", required: true, neverWrong: true },
  { key: "description", label: "Description", type: "STRING", groupKey: "line_items", isLineItem: true },
  { key: "quantity", label: "Quantity", type: "NUMBER", groupKey: "line_items", isLineItem: true },
  { key: "unit_price", label: "Unit price", type: "CURRENCY", groupKey: "line_items", isLineItem: true },
  { key: "amount", label: "Amount", type: "CURRENCY", groupKey: "line_items", isLineItem: true },
];
