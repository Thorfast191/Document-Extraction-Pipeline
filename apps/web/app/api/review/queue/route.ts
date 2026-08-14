import { NextRequest, NextResponse } from "next/server";
import { listReviewQueue } from "@dep/review";

export async function GET(req: NextRequest) {
  const tenantId = req.nextUrl.searchParams.get("tenantId");
  if (!tenantId) {
    return NextResponse.json({ error: "tenantId query param required" }, { status: 400 });
  }
  const items = await listReviewQueue(tenantId);
  return NextResponse.json({ items });
}
