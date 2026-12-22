import { withTenant } from "@dep/db";
import { fileResponse } from "../../../../../lib/file-response";
import { authedRoute, notFound } from "../../../../../lib/http";

/** The original upload, always as a download. */
export const GET = authedRoute<{ documentId: string }>(async ({ params, session }) => {
  const document = await withTenant(session.tenantId, (tx) =>
    tx.document.findUnique({ where: { id: params.documentId } }),
  );
  if (!document) throw notFound();
  return fileResponse(document.storageUri, document.mimeType ?? "application/octet-stream", document.originalFilename);
});
