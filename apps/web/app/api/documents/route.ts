import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withTenant } from "@dep/db";

/**
 * Resolved from this file's own location, not `process.cwd()` — see
 * apps/web/app/api/images/route.ts for why: cwd varies by how the process
 * that imports this module was started (`next dev` vs. `vitest run`).
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../");
const UPLOAD_DIR = path.join(REPO_ROOT, "storage", "uploads");

/** Gate 7 (docs/BUILD-SPEC.md): "a maximum file size." */
const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024;

const ALLOWED_EXTENSIONS = new Set([".pdf", ".jpg", ".jpeg", ".png", ".docx"]);

/**
 * Per-tenant rate limit (Gate 7). In-memory, single-process only — this is
 * a real limitation, not a placeholder: a multi-instance deployment needs a
 * shared store (Redis, or a DB-backed counter) instead. Documented here
 * rather than presented as a finished feature.
 */
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_UPLOADS = 10;
const uploadTimestampsByTenant = new Map<string, number[]>();

function isRateLimited(tenantId: string): boolean {
  const now = Date.now();
  const timestamps = (uploadTimestampsByTenant.get(tenantId) ?? []).filter(
    (t) => now - t < RATE_LIMIT_WINDOW_MS,
  );
  timestamps.push(now);
  uploadTimestampsByTenant.set(tenantId, timestamps);
  return timestamps.length > RATE_LIMIT_MAX_UPLOADS;
}

/**
 * Creates a Document row from an uploaded file. Does not run the pipeline
 * synchronously — `pnpm worker` (apps/web/scripts/worker.ts) picks up
 * status: "UPLOADED" documents on its next poll, keeping this request fast
 * and matching CLAUDE.md's separate worker process.
 */
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const tenantId = form.get("tenantId");
  const documentTypeId = form.get("documentTypeId");
  const file = form.get("file");

  if (typeof tenantId !== "string" || typeof documentTypeId !== "string" || !(file instanceof File)) {
    return NextResponse.json(
      { error: "tenantId, documentTypeId (form fields) and file (form file) are required" },
      { status: 400 },
    );
  }

  if (isRateLimited(tenantId)) {
    return NextResponse.json(
      { error: `Rate limit exceeded: max ${RATE_LIMIT_MAX_UPLOADS} uploads per ${RATE_LIMIT_WINDOW_MS / 1000}s per tenant.` },
      { status: 429 },
    );
  }

  if (file.size === 0) {
    return NextResponse.json({ error: "File is empty (0 bytes)." }, { status: 400 });
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return NextResponse.json(
      { error: `File exceeds the ${MAX_FILE_SIZE_BYTES / (1024 * 1024)}MB limit.` },
      { status: 413 },
    );
  }

  const ext = path.extname(file.name).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return NextResponse.json(
      { error: `Unsupported file extension "${ext}". Allowed: ${[...ALLOWED_EXTENSIONS].join(", ")}.` },
      { status: 400 },
    );
  }

  let document;
  try {
    document = await withTenant(tenantId, (tx) =>
      tx.document.create({
        data: {
          tenantId,
          documentTypeId,
          originalFilename: file.name,
          storageUri: "pending",
          status: "UPLOADED",
        },
      }),
    );
  } catch (err) {
    return NextResponse.json(
      { error: `Could not create document (check tenantId/documentTypeId): ${err instanceof Error ? err.message : String(err)}` },
      { status: 400 },
    );
  }

  const tenantDir = path.join(UPLOAD_DIR, tenantId);
  await mkdir(tenantDir, { recursive: true });
  const storageUri = path.join(tenantDir, `${document.id}-${randomUUID()}${ext}`);
  await writeFile(storageUri, Buffer.from(await file.arrayBuffer()));

  await withTenant(tenantId, (tx) => tx.document.update({ where: { id: document.id }, data: { storageUri } }));

  return NextResponse.json({ documentId: document.id, status: "UPLOADED" }, { status: 201 });
}
