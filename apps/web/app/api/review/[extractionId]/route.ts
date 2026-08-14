import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@dep/db";

export async function GET(req: NextRequest, { params }: { params: { extractionId: string } }) {
  const tenantId = req.nextUrl.searchParams.get("tenantId");
  if (!tenantId) {
    return NextResponse.json({ error: "tenantId query param required" }, { status: 400 });
  }

  const extraction = await withTenant(tenantId, (tx) =>
    tx.extraction.findUnique({
      where: { id: params.extractionId },
      include: {
        document: { include: { pages: true } },
        fields: { include: { field: true } },
      },
    }),
  );

  if (!extraction) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  return NextResponse.json({
    extractionId: extraction.id,
    documentFilename: extraction.document.originalFilename,
    pages: extraction.document.pages.map((p) => ({
      pageNumber: p.pageNumber,
      width: p.width,
      height: p.height,
      imageUrl: p.imageUri
        ? `/api/images?path=${encodeURIComponent(p.imageUri)}&tenantId=${encodeURIComponent(tenantId)}`
        : null,
    })),
    fields: extraction.fields.map((f) => ({
      extractionFieldId: f.id,
      key: f.field.key,
      label: f.field.label,
      value: f.value,
      grounded: f.grounded,
      pageNumber: extraction.document.pages.find((p) => p.id === f.pageId)?.pageNumber ?? null,
      bbox:
        f.bboxX != null && f.bboxY != null && f.bboxWidth != null && f.bboxHeight != null
          ? { x: f.bboxX, y: f.bboxY, width: f.bboxWidth, height: f.bboxHeight }
          : null,
      neverWrong: f.field.neverWrong,
    })),
  });
}
