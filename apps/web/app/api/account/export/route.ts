import { exportAccount } from "../../../../lib/account";
import { fileHeaders } from "../../../../lib/file-response";
import { authedRoute, limit } from "../../../../lib/http";

/** Downloads everything the company has stored, as one ZIP file. */
export const POST = authedRoute(
  async ({ session }) => {
    await limit(`account-export:${session.tenantId}`, { limit: 5, windowSeconds: 3600 }, "Too many downloads. Try again in an hour.");
    const stream = await exportAccount({ tenantId: session.tenantId, exportedBy: session.email });
    const day = new Date().toISOString().slice(0, 10);
    return new Response(stream, { headers: fileHeaders("application/zip", `invoice-inbox-${day}.zip`) });
  },
  { role: "OWNER" },
);
