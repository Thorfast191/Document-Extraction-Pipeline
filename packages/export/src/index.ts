import { createHash, createHmac } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withTenant, type TenantScopedClient } from "@dep/db";

export type ExportFormat = "CSV" | "JSON" | "WEBHOOK";

export interface ExportResult {
  format: ExportFormat;
  payloadUri: string;
  /** Backs the byte-identical re-export gate in Phase 6. */
  checksum: string;
}

export interface WebhookDeliveryResult {
  delivered: boolean;
  attempt: number;
  statusCode: number | null;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../");
const EXPORT_STORAGE_DIR = path.join(REPO_ROOT, "storage", "exports");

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
    .sort((a, b) => a.key.localeCompare(b.key));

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
        .sort((a, b) => a.key.localeCompare(b.key)),
    }));

  return {
    extractionId: extraction.id,
    documentId: extraction.documentId,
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

function csvEscape(value: string): string {
  if (/[",\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * One row per line item, with header fields repeated on every row. Documents
 * with no line items produce a single row of header fields. Column order is
 * header field keys (sorted) followed by `line_item_<key>` columns (sorted),
 * matching the deterministic field ordering used for JSON.
 */
function toCsvBuffer(payload: ExtractionPayload): Buffer {
  const headerKeys = payload.fields.map((f) => f.key);
  const lineItemKeys = Array.from(
    new Set(payload.lineItems.flatMap((li) => li.values.map((v) => v.key))),
  ).sort((a, b) => a.localeCompare(b));

  const columns = [
    ...headerKeys,
    ...lineItemKeys.map((k) => `line_item_${k}`),
  ];
  if (payload.lineItems.length > 0) {
    columns.push("line_item_row_index");
  }

  const headerFieldValue = new Map(payload.fields.map((f) => [f.key, f.normalizedValue ?? f.value ?? ""]));

  const rows: string[][] = [];
  if (payload.lineItems.length === 0) {
    rows.push(headerKeys.map((k) => headerFieldValue.get(k) ?? ""));
  } else {
    for (const li of payload.lineItems) {
      const liValue = new Map(li.values.map((v) => [v.key, v.normalizedValue ?? v.value ?? ""]));
      const row = [
        ...headerKeys.map((k) => headerFieldValue.get(k) ?? ""),
        ...lineItemKeys.map((k) => liValue.get(k) ?? ""),
        String(li.rowIndex),
      ];
      rows.push(row);
    }
  }

  const lines = [columns.join(","), ...rows.map((row) => row.map(csvEscape).join(","))];
  return Buffer.from(lines.join("\n") + "\n", "utf8");
}

function checksumOf(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

/**
 * Renders an extraction into the given format, writes it under
 * storage/exports/, and records an Export row (audit trail — CLAUDE.md).
 * Rendering is deterministic (see loadExtractionPayload), so calling this
 * again for an unchanged extraction reproduces the same checksum.
 */
export async function exportExtraction(
  extractionId: string,
  tenantId: string,
  format: Exclude<ExportFormat, "WEBHOOK">,
): Promise<ExportResult> {
  return withTenant(tenantId, async (tx) => {
    const payload = await loadExtractionPayload(tx, extractionId);
    const buffer = format === "CSV" ? toCsvBuffer(payload) : toJsonBuffer(payload);
    const checksum = checksumOf(buffer);

    const extension = format === "CSV" ? "csv" : "json";
    const dir = path.join(EXPORT_STORAGE_DIR, tenantId, extractionId);
    await mkdir(dir, { recursive: true });
    const payloadUri = path.join(dir, `export.${extension}`);
    await writeFile(payloadUri, buffer);

    await tx.export.create({
      data: {
        tenantId,
        extractionId,
        schemaVersionId: payload.schemaVersionId,
        format,
        payloadUri,
        checksum,
      },
    });

    return { format, payloadUri, checksum };
  });
}

/**
 * Delivers the same canonical JSON payload used by exportExtraction("JSON")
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
        body: buffer,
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
