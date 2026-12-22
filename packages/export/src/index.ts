import { createHash, createHmac } from "node:crypto";
import { withTenant, type TenantScopedClient } from "@dep/db";

export type ExportFormat = "CSV" | "JSON" | "WEBHOOK";

export interface WebhookDeliveryResult {
  delivered: boolean;
  attempt: number;
  statusCode: number | null;
}

const WEBHOOK_MAX_ATTEMPTS = 3;
const WEBHOOK_RETRY_BASE_MS = 500;

interface ExtractionPayloadField {
  key: string;
  label: string;
  type: string;
  value: string | null;
  normalizedValue: string | null;
  confidence: number | null;
  grounded: boolean;
  neverWrong: boolean;
}

interface ExtractionPayloadLineItem {
  rowIndex: number;
  rowKind: string;
  values: ExtractionPayloadField[];
}

interface ExtractionPayload {
  extractionId: string;
  documentId: string;
  fileName: string;
  documentType: string;
  schemaVersionId: string;
  schemaVersion: number;
  status: string;
  fields: ExtractionPayloadField[];
  lineItems: ExtractionPayloadLineItem[];
}

/**
 * Loads and canonicalizes an extraction into the shape every export format is
 * derived from. Fields and line items are sorted by key/rowIndex so the same
 * extraction state always produces byte-identical output (the re-export
 * gate) regardless of database row order.
 */
async function loadExtractionPayload(
  tx: TenantScopedClient,
  extractionId: string,
): Promise<ExtractionPayload> {
  const extraction = await tx.extraction.findUniqueOrThrow({
    where: { id: extractionId },
    include: {
      document: { include: { documentType: true } },
      schemaVersion: true,
      fields: { include: { field: true } },
      lineItems: {
        include: { values: { include: { field: true } } },
      },
    },
  });

  const fields: ExtractionPayloadField[] = extraction.fields
    .map((ef) => ({
      key: ef.field.key,
      label: ef.field.label,
      type: ef.field.type,
      value: ef.value,
      normalizedValue: ef.normalizedValue,
      confidence: ef.confidence,
      grounded: ef.grounded,
      neverWrong: ef.field.neverWrong,
    }))
    .sort(byColumnOrder);

  const lineItems: ExtractionPayloadLineItem[] = extraction.lineItems
    .slice()
    .sort((a, b) => a.rowIndex - b.rowIndex)
    .map((li) => ({
      rowIndex: li.rowIndex,
      rowKind: li.rowKind,
      values: li.values
        .map((v) => ({
          key: v.field.key,
          label: v.field.label,
          type: v.field.type,
          value: v.value,
          normalizedValue: v.normalizedValue,
          confidence: v.confidence,
          grounded: v.grounded,
          neverWrong: v.field.neverWrong,
        }))
        .sort(byColumnOrder),
    }));

  return {
    extractionId: extraction.id,
    documentId: extraction.documentId,
    fileName: extraction.document.originalFilename,
    documentType: extraction.document.documentType.key,
    schemaVersionId: extraction.schemaVersionId,
    schemaVersion: extraction.schemaVersion.version,
    status: extraction.status,
    fields,
    lineItems,
  };
}

function toJsonBuffer(payload: ExtractionPayload): Buffer {
  return Buffer.from(JSON.stringify(payload, null, 2), "utf8");
}

/** The order a bookkeeper reads an invoice in. Keys not listed here follow, alphabetically. */
const COLUMN_ORDER = [
  "invoice_number",
  "invoice_date",
  "due_date",
  "vendor_name",
  "bill_to_name",
  "subtotal",
  "tax_amount",
  "total_amount",
  "description",
  "quantity",
  "unit_price",
  "amount",
];

function byColumnOrder(a: { key: string }, b: { key: string }): number {
  const rank = (key: string) => (COLUMN_ORDER.includes(key) ? COLUMN_ORDER.indexOf(key) : COLUMN_ORDER.length);
  return rank(a.key) - rank(b.key) || a.key.localeCompare(b.key);
}

const PLAIN_NUMBER = /^[+-]?[\d.,]+$/;

/**
 * Text on an invoice is written by a stranger. A cell that starts like a
 * formula would run when the file is opened in a spreadsheet, so it gets a
 * leading apostrophe, which spreadsheets show as plain text. Ordinary negative
 * amounts are left alone.
 */
export function csvCell(value: string): string {
  const text = /^\s*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|^[\t\r\n]/.test(value) && !PLAIN_NUMBER.test(value) ? `'${value}` : value;
  return /[",;\t\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * One row per line item, with the invoice's own fields repeated on every row.
 * An invoice without line items gets a single row. Starts with a byte-order
 * mark so that Excel reads accents and currency signs correctly.
 */
function toCsvBuffer(payloads: ExtractionPayload[]): Buffer {
  const keysOf = (fields: ExtractionPayloadField[]) =>
    [...new Map(fields.map((f) => [f.key, f])).values()].sort(byColumnOrder).map((f) => f.key);
  const headerKeys = keysOf(payloads.flatMap((p) => p.fields));
  const lineKeys = keysOf(payloads.flatMap((p) => p.lineItems.flatMap((li) => li.values)));
  const cells = (fields: ExtractionPayloadField[], keys: string[]) => {
    const byKey = new Map(fields.map((f) => [f.key, f.normalizedValue ?? f.value ?? ""]));
    return keys.map((k) => byKey.get(k) ?? "");
  };

  const rows = [["file_name", ...headerKeys, "line_number", ...lineKeys.map((k) => `line_item_${k}`)]];
  for (const p of payloads) {
    const header = [p.fileName, ...cells(p.fields, headerKeys)];
    if (p.lineItems.length === 0) rows.push([...header, "", ...lineKeys.map(() => "")]);
    for (const li of p.lineItems) rows.push([...header, String(li.rowIndex + 1), ...cells(li.values, lineKeys)]);
  }
  return Buffer.from(`\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`, "utf8");
}

function checksumOf(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export type ExportOutcome =
  | { ok: true; content: Buffer; checksum: string }
  | { ok: false; kind: "NOT_FOUND" | "NOT_APPROVED" };

/**
 * Renders approved documents as one file and records who exported each of them.
 * Nothing is written to disk, so there is no extra copy to protect or delete.
 * Unchanged documents always produce byte-identical output (the re-export gate).
 */
export async function exportDocuments(input: {
  tenantId: string;
  documentIds: string[];
  format: Exclude<ExportFormat, "WEBHOOK">;
  exportedBy: string;
}): Promise<ExportOutcome> {
  const { tenantId, format, exportedBy } = input;
  const documentIds = [...new Set(input.documentIds)];
  return withTenant(tenantId, async (tx): Promise<ExportOutcome> => {
    const payloads: ExtractionPayload[] = [];
    for (const documentId of documentIds) {
      const document = await tx.document.findUnique({
        where: { id: documentId },
        include: { extractions: { orderBy: { createdAt: "desc" }, take: 1 } },
      });
      const extraction = document?.extractions[0];
      if (!document || !extraction) return { ok: false, kind: "NOT_FOUND" };
      if (document.status !== "APPROVED") return { ok: false, kind: "NOT_APPROVED" };
      payloads.push(await loadExtractionPayload(tx, extraction.id));
    }
    const content =
      format === "CSV" ? toCsvBuffer(payloads) : Buffer.from(`${JSON.stringify({ invoices: payloads }, null, 2)}\n`, "utf8");
    const checksum = checksumOf(content);
    await tx.export.createMany({
      data: payloads.map((p) => ({
        tenantId,
        extractionId: p.extractionId,
        schemaVersionId: p.schemaVersionId,
        format,
        payloadUri: "download",
        checksum,
        exportedBy,
      })),
    });
    // Kept even after the document is deleted, unlike the export rows above.
    await tx.auditEvent.createMany({
      data: payloads.map((p) => ({ tenantId, action: "document.exported", actor: exportedBy, documentId: p.documentId, detail: { format } })),
    });
    return { ok: true, content, checksum };
  });
}

/**
 * Delivers the canonical JSON payload of one extraction
 * to a webhook URL, signed with HMAC-SHA256 (WEBHOOK_SIGNING_SECRET) so the
 * receiver can verify authenticity. Retries transient failures (network
 * errors, 5xx) with exponential backoff; 4xx responses are not retried since
 * retrying an unchanged payload against a rejecting endpoint won't help.
 * Every attempt is logged (cost/latency logging convention from
 * packages/extract/src/client.ts) and, on completion, an Export row is
 * written for the audit trail.
 */
export async function deliverWebhook(
  extractionId: string,
  tenantId: string,
  url: string,
): Promise<WebhookDeliveryResult> {
  const { payload, buffer, checksum, schemaVersionId } = await withTenant(tenantId, async (tx) => {
    const p = await loadExtractionPayload(tx, extractionId);
    const b = toJsonBuffer(p);
    return { payload: p, buffer: b, checksum: checksumOf(b), schemaVersionId: p.schemaVersionId };
  });

  const secret = process.env.WEBHOOK_SIGNING_SECRET;
  const signature = secret ? createHmac("sha256", secret).update(buffer).digest("hex") : null;

  let lastStatusCode: number | null = null;
  let attempt = 0;

  while (attempt < WEBHOOK_MAX_ATTEMPTS) {
    attempt += 1;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(signature ? { "x-dep-signature": signature } : {}),
        },
        body: new Uint8Array(buffer),
      });
      lastStatusCode = response.status;
      console.log(
        `[export] webhook extractionId=${extractionId} attempt=${attempt} statusCode=${response.status}`,
      );

      if (response.ok) {
        await withTenant(tenantId, (tx) =>
          tx.export.create({
            data: {
              tenantId,
              extractionId,
              schemaVersionId,
              format: "WEBHOOK",
              payloadUri: url,
              checksum,
            },
          }),
        );
        return { delivered: true, attempt, statusCode: response.status };
      }

      if (response.status >= 400 && response.status < 500) {
        return { delivered: false, attempt, statusCode: response.status };
      }
    } catch (err) {
      console.log(
        `[export] webhook extractionId=${extractionId} attempt=${attempt} error=${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (attempt < WEBHOOK_MAX_ATTEMPTS) {
      await sleep(WEBHOOK_RETRY_BASE_MS * 2 ** (attempt - 1));
    }
  }

  return { delivered: false, attempt, statusCode: lastStatusCode };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
