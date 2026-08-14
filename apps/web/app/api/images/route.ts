import { NextRequest, NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withTenant } from "@dep/db";

/**
 * Resolved from this file's own location, not `process.cwd()` — `next dev`
 * happens to start with cwd = apps/web, but `vitest run` at the repo root
 * does not, and a path built off the wrong cwd would silently reject every
 * real path as "not allowed" (or worse, allow the wrong tree).
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../");
const ALLOWED_ROOTS = [
  path.join(REPO_ROOT, "storage"),
  path.join(REPO_ROOT, "fixtures"),
  path.join(REPO_ROOT, "packages"),
];

/**
 * Streams a locally-stored page image. This prototype has no object
 * storage service yet (Phase 2 skeleton only defines storage_uri as a
 * string) — the allowed-root check below is only a path-traversal guard,
 * not access control. The real tenant boundary is the `Page` lookup: a
 * caller can only read an image if a `Page` row with that exact `imageUri`
 * is visible under `withTenant(tenantId, ...)`, i.e. RLS proves the page
 * belongs to that tenant. Without this, any tenant could enumerate another
 * tenant's `storage/uploads/<tenantId>/...` paths (docs/BUILD-SPEC.md
 * Phase 7: "adversarial tenant isolation across every route").
 */
export async function GET(req: NextRequest) {
  const rawPath = req.nextUrl.searchParams.get("path");
  const tenantId = req.nextUrl.searchParams.get("tenantId");
  if (!rawPath || !tenantId) {
    return NextResponse.json({ error: "path and tenantId query params required" }, { status: 400 });
  }

  const resolved = path.resolve(rawPath);
  const isAllowed = ALLOWED_ROOTS.some((root) => resolved.startsWith(root));
  if (!isAllowed) {
    return NextResponse.json({ error: "path not allowed" }, { status: 403 });
  }

  const page = await withTenant(tenantId, (tx) => tx.page.findFirst({ where: { imageUri: resolved } }));
  if (!page) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  try {
    const buf = await readFile(resolved);
    return new NextResponse(new Uint8Array(buf), {
      headers: { "Content-Type": "image/png", "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
}
