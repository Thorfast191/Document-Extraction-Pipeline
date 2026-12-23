import { withTenant } from "@dep/db";
import { fileResponse } from "../../../../../lib/file-response";
import { authedRoute, notFound } from "../../../../../lib/http";

/** Page images are found by id only. The browser never sends or sees a path. */
export const GET = authedRoute<{ pageId: string }>(async ({ params, session }) => {
  const page = await withTenant(session.tenantId, (tx) => tx.page.findUnique({ where: { id: params.pageId } }));
  if (!page?.imageUri) throw notFound();
  return fileResponse(page.imageUri, page.imageUri.endsWith(".png") ? "image/png" : "image/jpeg");
});
