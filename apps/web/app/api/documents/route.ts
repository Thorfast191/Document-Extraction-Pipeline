import { NextResponse } from "next/server";
import { STATUS_GROUPS, type StatusGroup } from "../../../lib/display";
import { createDocument, listDocuments } from "../../../lib/documents";
import { ApiError, authedRoute, limit } from "../../../lib/http";
import { cleanFileName, MAX_FILE_BYTES, sniffFile } from "../../../lib/upload";

/** Room for the form's own boundaries and headers around the file. */
const MAX_BODY_BYTES = MAX_FILE_BYTES + 64 * 1024;
const TOO_LARGE = `This file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`;

export const GET = authedRoute(async ({ req, session }) => {
  const params = req.nextUrl.searchParams;
  const group = params.get("status");
  return NextResponse.json(
    await listDocuments({
      tenantId: session.tenantId,
      query: (params.get("q") ?? "").replaceAll("\0", "").trim().slice(0, 100),
      group: STATUS_GROUPS.includes(group as StatusGroup) ? (group as StatusGroup) : null,
      page: Number.parseInt(params.get("page") ?? "1", 10) || 1,
    }),
  );
});

/** Stores one uploaded file. The worker reads it later, so this stays fast. */
export const POST = authedRoute(async ({ req, session }) => {
  await limit(`upload:${session.tenantId}`, { limit: 200, windowSeconds: 600 }, "Too many uploads. Please wait a few minutes.");

  // Refused before the body is read into memory.
  const length = Number(req.headers.get("content-length") ?? Number.NaN);
  if (!Number.isInteger(length)) throw new ApiError(411, "The upload has no size.");
  if (length > MAX_BODY_BYTES) throw new ApiError(413, TOO_LARGE);

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) throw new ApiError(400, "Choose a file to upload.");

  const bytes = Buffer.from(await file.arrayBuffer());
  const sniffed = sniffFile(bytes);
  if (!sniffed.ok) throw new ApiError(bytes.length > MAX_FILE_BYTES ? 413 : 415, sniffed.reason);

  const result = await createDocument({
    tenantId: session.tenantId,
    uploadedBy: session.email,
    fileName: cleanFileName(file.name),
    bytes,
    file: sniffed,
    allowDuplicate: form?.get("allowDuplicate") === "yes",
  });
  if (!result.ok) throw new ApiError(409, "This file was already added.", { duplicateOf: result.duplicateOf });
  return NextResponse.json({ documentId: result.id }, { status: 201 });
});
