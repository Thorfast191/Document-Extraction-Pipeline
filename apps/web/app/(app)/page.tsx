import { listDocuments } from "../../lib/documents";
import { requirePageSession } from "../../lib/session";
import { Inbox } from "./inbox";

export default async function InboxPage() {
  const { tenantId } = await requirePageSession();
  const initial = await listDocuments({ tenantId, query: "", group: null, page: 1 });
  return <Inbox initial={initial} />;
}
