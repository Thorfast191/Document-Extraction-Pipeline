import { NextResponse } from "next/server";
import { deleteDocument, getDocumentDetail } from "../../../../lib/documents";
import { authedRoute, notFound } from "../../../../lib/http";

export const GET = authedRoute<{ documentId: string }>(async ({ params, session }) => {
  const document = await getDocumentDetail(session.tenantId, params.documentId);
  if (!document) throw notFound();
  return NextResponse.json(document);
});

export const DELETE = authedRoute<{ documentId: string }>(async ({ params, session }) => {
  const deleted = await deleteDocument({
    tenantId: session.tenantId,
    documentId: params.documentId,
    deletedBy: session.email,
  });
  if (!deleted) throw notFound();
  return NextResponse.json({ ok: true });
});
