import { statusGroup, statusLabel } from "../../lib/display";

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge badge-${statusGroup(status)}`}>{statusLabel(status)}</span>;
}
