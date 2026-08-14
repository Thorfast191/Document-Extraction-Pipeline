import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { adminPrisma } from "@dep/db";
import { GET as imagesGet } from "./images/route.js";
import { GET as reviewQueueGet } from "./review/queue/route.js";
import { GET as extractionGet } from "./review/[extractionId]/route.js";
import { POST as correctionPost } from "./review/correction/route.js";
import { POST as documentsPost } from "./documents/route.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../");

/**
 * Gate 7 (docs/BUILD-SPEC.md Phase 7): "adversarial tenant isolation across
 * every route and API handler." packages/db's tenant-isolation.test.ts
 * already proves RLS itself works; this proves the HTTP route handlers
 * actually pass tenant context through to it and don't leak cross-tenant
 * data via some other path (e.g. a route that reads a file straight off a
 * client-supplied path without checking who it belongs to — the bug found
 * and fixed in api/images/route.ts while writing this suite).
 */
describe("adversarial tenant isolation across API routes", () => {
  let tenantAId: string;
  let tenantBId: string;
  let documentTypeId: string;
  let extractionAId: string;
  let extractionFieldAId: string;
  let reviewItemAId: string;
  let reviewItemBId: string;
  let imagePathA: string;
  const uploadedDocumentIds: string[] = [];

  beforeAll(async () => {
    const documentType = await adminPrisma.documentType.upsert({
      where: { key: "invoice" },
      update: {},
      create: { key: "invoice", label: "Invoice" },
    });
    documentTypeId = documentType.id;

    const tenantA = await adminPrisma.tenant.create({ data: { name: "Route Isolation Tenant A" } });
    const tenantB = await adminPrisma.tenant.create({ data: { name: "Route Isolation Tenant B" } });
    tenantAId = tenantA.id;
    tenantBId = tenantB.id;

    const schemaA = await adminPrisma.schema.create({
      data: { tenantId: tenantAId, documentTypeId, name: "Route Isolation Schema A" },
    });
    const svA = await adminPrisma.schemaVersion.create({
      data: { tenantId: tenantAId, schemaId: schemaA.id, version: 1, isActive: true },
    });
    const totalFieldA = await adminPrisma.field.create({
      data: {
        tenantId: tenantAId,
        schemaVersionId: svA.id,
        key: "total_amount",
        label: "Total",
        type: "CURRENCY",
        groupKey: "monetary_summary",
        neverWrong: true,
      },
    });

    const docA = await adminPrisma.document.create({
      data: {
        tenantId: tenantAId,
        documentTypeId,
        originalFilename: "route-isolation-a.pdf",
        storageUri: "test/route-isolation-a.pdf",
        status: "NEEDS_REVIEW",
      },
    });
    const extractionA = await adminPrisma.extraction.create({
      data: { tenantId: tenantAId, documentId: docA.id, schemaVersionId: svA.id, status: "NEEDS_REVIEW" },
    });
    extractionAId = extractionA.id;
    const extractionFieldA = await adminPrisma.extractionField.create({
      data: {
        tenantId: tenantAId,
        extractionId: extractionAId,
        fieldId: totalFieldA.id,
        value: "999.00",
        normalizedValue: "999.00",
      },
    });
    extractionFieldAId = extractionFieldA.id;

    imagePathA = path.join(REPO_ROOT, "storage", "uploads", tenantAId, "route-isolation-test-page.png");
    await mkdir(path.dirname(imagePathA), { recursive: true });
    await writeFile(imagePathA, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await adminPrisma.page.create({
      data: { tenantId: tenantAId, documentId: docA.id, pageNumber: 1, width: 100, height: 100, imageUri: imagePathA },
    });

    const reviewItemA = await adminPrisma.reviewItem.create({
      data: { tenantId: tenantAId, extractionId: extractionAId, priority: 0, status: "PENDING" },
    });
    reviewItemAId = reviewItemA.id;

    // Tenant B's own extraction/review item, only to prove queue scoping excludes it from A's view (and vice versa).
    const schemaB = await adminPrisma.schema.create({
      data: { tenantId: tenantBId, documentTypeId, name: "Route Isolation Schema B" },
    });
    const svB = await adminPrisma.schemaVersion.create({
      data: { tenantId: tenantBId, schemaId: schemaB.id, version: 1, isActive: true },
    });
    const docB = await adminPrisma.document.create({
      data: {
        tenantId: tenantBId,
        documentTypeId,
        originalFilename: "route-isolation-b.pdf",
        storageUri: "test/route-isolation-b.pdf",
        status: "NEEDS_REVIEW",
      },
    });
    const extractionB = await adminPrisma.extraction.create({
      data: { tenantId: tenantBId, documentId: docB.id, schemaVersionId: svB.id, status: "NEEDS_REVIEW" },
    });
    const reviewItemB = await adminPrisma.reviewItem.create({
      data: { tenantId: tenantBId, extractionId: extractionB.id, priority: 0, status: "PENDING" },
    });
    reviewItemBId = reviewItemB.id;
  });

  afterAll(async () => {
    await rm(path.dirname(imagePathA), { recursive: true, force: true });
    for (const id of uploadedDocumentIds) {
      const doc = await adminPrisma.document.findUnique({ where: { id } });
      if (doc?.storageUri && doc.storageUri !== "pending") {
        await rm(doc.storageUri, { force: true });
      }
    }
    await adminPrisma.correction.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
    await adminPrisma.validation.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
    await adminPrisma.reviewItem.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
    await adminPrisma.page.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
    await adminPrisma.extractionField.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
    await adminPrisma.extraction.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
    await adminPrisma.document.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
    await adminPrisma.field.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
    await adminPrisma.schemaVersion.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
    await adminPrisma.schema.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
    await adminPrisma.tenant.deleteMany({ where: { id: { in: [tenantAId, tenantBId] } } });
    await adminPrisma.$disconnect();
  });

  it("GET /api/review/queue only returns the requesting tenant's items", async () => {
    const req = new NextRequest(`http://localhost/api/review/queue?tenantId=${tenantAId}`);
    const res = await reviewQueueGet(req);
    const body = (await res.json()) as { items: Array<{ reviewItemId: string }> };
    const ids = body.items.map((i) => i.reviewItemId);
    expect(ids).toContain(reviewItemAId);
    expect(ids).not.toContain(reviewItemBId);
  });

  it("GET /api/review/[extractionId] returns 404 when the tenant does not own the extraction", async () => {
    const req = new NextRequest(`http://localhost/api/review/${extractionAId}?tenantId=${tenantBId}`);
    const res = await extractionGet(req, { params: { extractionId: extractionAId } });
    expect(res.status).toBe(404);
  });

  it("GET /api/review/[extractionId] returns the extraction to its own tenant", async () => {
    const req = new NextRequest(`http://localhost/api/review/${extractionAId}?tenantId=${tenantAId}`);
    const res = await extractionGet(req, { params: { extractionId: extractionAId } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { extractionId: string };
    expect(body.extractionId).toBe(extractionAId);
  });

  it("GET /api/images serves a page image only to the tenant that owns it", async () => {
    const reqForeign = new NextRequest(
      `http://localhost/api/images?path=${encodeURIComponent(imagePathA)}&tenantId=${tenantBId}`,
    );
    const resForeign = await imagesGet(reqForeign);
    expect(resForeign.status).toBe(404);

    const reqOwn = new NextRequest(
      `http://localhost/api/images?path=${encodeURIComponent(imagePathA)}&tenantId=${tenantAId}`,
    );
    const resOwn = await imagesGet(reqOwn);
    expect(resOwn.status).toBe(200);
  });

  it("POST /api/review/correction cannot modify another tenant's review item", async () => {
    const req = new NextRequest("http://localhost/api/review/correction", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        reviewItemId: reviewItemAId,
        tenantId: tenantBId,
        extractionFieldId: extractionFieldAId,
        originalValue: "999.00",
        correctedValue: "1.00",
      }),
    });

    await expect(correctionPost(req)).rejects.toThrow();

    const field = await adminPrisma.extractionField.findUniqueOrThrow({ where: { id: extractionFieldAId } });
    expect(field.value).toBe("999.00");
  });

  it("POST /api/documents creates a row only the uploading tenant can see", async () => {
    const form = new FormData();
    form.set("tenantId", tenantAId);
    form.set("documentTypeId", documentTypeId);
    form.set("file", new File([Buffer.from("%PDF-1.4 test")], "route-isolation-upload.pdf", { type: "application/pdf" }));

    const req = new NextRequest("http://localhost/api/documents", { method: "POST", body: form });
    const res = await documentsPost(req);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { documentId: string };
    uploadedDocumentIds.push(body.documentId);

    const { withTenant } = await import("@dep/db");
    const asOwner = await withTenant(tenantAId, (tx) => tx.document.findUnique({ where: { id: body.documentId } }));
    expect(asOwner?.id).toBe(body.documentId);

    const asOther = await withTenant(tenantBId, (tx) => tx.document.findUnique({ where: { id: body.documentId } }));
    expect(asOther).toBeNull();
  });
});
