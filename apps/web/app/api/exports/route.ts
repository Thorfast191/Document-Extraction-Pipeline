import { z } from "zod";
import { exportDocuments } from "@dep/export";
import { fileHeaders } from "../../../lib/file-response";
import { ApiError, authedRoute, limit, notFound, readJson } from "../../../lib/http";

const Body = z.object({
  documentIds: z.array(z.string().min(1).max(64)).min(1, "Choose at least one invoice.").max(200, "Export at most 200 invoices at a time."),
  format: z.enum(["CSV", "JSON"]),
});

/** Downloads approved invoices as one file, and records who did it. */
export const POST = authedRoute(async ({ req, session }) => {
  await limit(`export:${session.tenantId}`, { limit: 60, windowSeconds: 600 });
  const { documentIds, format } = await readJson(req, Body);
  const result = await exportDocuments({
    tenantId: session.tenantId,
    documentIds,
    format,
    exportedBy: session.email,
  });
  if (!result.ok) {
    if (result.kind === "NOT_FOUND") throw notFound();
    throw new ApiError(409, "Only approved invoices can be exported.");
  }
  const csv = format === "CSV";
  const day = new Date().toISOString().slice(0, 10);
  return new Response(new Uint8Array(result.content), {
    headers: fileHeaders(csv ? "text/csv; charset=utf-8" : "application/json", `invoices-${day}.${csv ? "csv" : "json"}`),
  });
});
