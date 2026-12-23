import { STATUS_GROUPS } from "../../lib/display";
import { listDocuments } from "../../lib/documents";
import { requirePageSession } from "../../lib/session";
import { Inbox } from "./inbox";

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ status?: string | string[] }> }) {
  const { tenantId } = await requirePageSession();
  const { status } = await searchParams;
  const group = STATUS_GROUPS.find((g) => g === status) ?? null;
  const initial = await listDocuments({ tenantId, query: "", group, page: 1 });
  // The key starts the list afresh when a link asks for another filter.
  return <Inbox key={group} initial={initial} initialGroup={group} />;
}
