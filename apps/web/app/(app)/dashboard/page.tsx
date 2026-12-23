import type { Metadata } from "next";
import Link from "next/link";
import { companyDashboard } from "../../../lib/dashboard";
import { ago, monthName, partOf } from "../../../lib/display";
import { requirePageSession } from "../../../lib/session";
import { Bar, Tile, Tiles } from "../../_ui/tiles";

export const metadata: Metadata = { title: "Dashboard" };

export default async function DashboardPage() {
  const { tenantId } = await requirePageSession();
  const { waiting, months, activity } = await companyDashboard(tenantId);
  const now = months.at(-1);
  const most = Math.max(...months.map((m) => m.added));
  const nothing = Object.values(waiting).every((n) => n === 0);

  return (
    <>
      <h1>Dashboard</h1>

      <h2>Waiting for you</h2>
      {nothing ? (
        <p className="notice notice-good">
          Nothing is waiting. <Link href="/">Add invoices</Link>
        </p>
      ) : (
        <Tiles>
          <Tile label="Needs review" value={waiting.review} href="/?status=review" />
          <Tile label="Could not read" value={waiting.failed} href="/?status=failed" />
          <Tile label="Approved, not exported yet" value={waiting.notExported} href="/?status=approved" />
          {waiting.paused > 0 && (
            <Tile label="Paused" value={waiting.paused} note="Read as soon as there is room in the monthly limit" href="/?status=reading" />
          )}
        </Tiles>
      )}

      <h2>This month</h2>
      <Tiles>
        <Tile label="Added" value={now?.added ?? 0} />
        <Tile label="Approved" value={now?.approved ?? 0} />
        <Tile
          label="Approved without changes"
          value={partOf(now?.approvedUnchanged ?? 0, now?.approved ?? 0)}
          note={now?.approved ? `${now.approvedUnchanged} of ${now.approved}` : "Nothing approved yet"}
        />
      </Tiles>

      <h2 id="months">Last 6 months</h2>
      <table className="list list-small" aria-labelledby="months">
        <thead>
          <tr>
            <th scope="col">Month</th>
            <th scope="col" className="amount">
              Added
            </th>
            <th scope="col" className="bar-cell">
              <span className="visually-hidden">Added, as a bar</span>
            </th>
            <th scope="col" className="amount">
              Approved
            </th>
            <th scope="col" className="amount">
              Without changes
            </th>
          </tr>
        </thead>
        <tbody>
          {months.map((m) => (
            <tr key={m.month}>
              <td>{monthName(m.month)}</td>
              <td data-label="Added" className="amount">
                {m.added}
              </td>
              <td className="bar-cell">
                <Bar share={most === 0 ? 0 : m.added / most} />
              </td>
              <td data-label="Approved" className="amount">
                {m.approved}
              </td>
              <td data-label="Without changes" className="amount">
                {partOf(m.approvedUnchanged, m.approved)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Recent activity</h2>
      {activity.length === 0 ? (
        <p>Nothing has happened yet.</p>
      ) : (
        <ul className="people activity">
          {activity.map((a) => (
            <li key={a.id}>
              <span>
                {a.actor} {a.text} {a.document && <Link href={`/documents/${a.document.id}`}>{a.document.name}</Link>}
              </span>
              <time dateTime={a.at} className="sub">
                {ago(a.at)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
