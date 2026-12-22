import { groupLabel, statusGroup } from "../../lib/display";

export function StatusBadge({ status }: { status: string }) {
  const group = statusGroup(status);
  return <span className={`badge badge-${group}`}>{groupLabel(group)}</span>;
}
