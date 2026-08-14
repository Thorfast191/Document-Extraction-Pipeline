import { NextRequest, NextResponse } from "next/server";
import { recordCorrection } from "@dep/review";

interface CorrectionBody {
  reviewItemId: string;
  tenantId: string;
  extractionFieldId?: string;
  lineItemValueId?: string;
  originalValue: string | null;
  correctedValue: string | null;
  correctedBy?: string;
}

export async function POST(req: NextRequest) {
  const body = (await req.json()) as CorrectionBody;
  if (!body.reviewItemId || !body.tenantId) {
    return NextResponse.json({ error: "reviewItemId and tenantId are required" }, { status: 400 });
  }

  const validations = await recordCorrection({
    reviewItemId: body.reviewItemId,
    tenantId: body.tenantId,
    extractionFieldId: body.extractionFieldId,
    lineItemValueId: body.lineItemValueId,
    originalValue: body.originalValue,
    correctedValue: body.correctedValue,
    correctedBy: body.correctedBy ?? "web-reviewer",
  });

  return NextResponse.json({ validations });
}
