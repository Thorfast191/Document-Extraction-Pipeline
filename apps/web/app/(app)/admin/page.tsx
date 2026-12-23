import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ago, dollars, partOf } from "../../../lib/display";
import { adminOverview, monitorReport, type CompanyRow, type MonitorReport } from "../../../lib/operator";
import { requirePageSession } from "../../../lib/session";
import { Tile, Tiles } from "../../_ui/tiles";
import { AddCompany } from "./forms";

export const metadata: Metadata = { title: "Admin" };

export default async function AdminPage() {
  const session = await requirePageSession();
  if (!session.isOperator) notFound();
  const [{ companies, aiCostUsd, limits }, report] = await Promise.all([adminOverview(), monitorReport()]);
  const sum = (key: "added" | "approved" | "approvedUnchanged" | "inReview" | "failed" | "paused") =>
    companies.reduce((total, c) => total + c[key], 0);

  return (
    <>
      <h1>Admin</h1>
      <p>Every company, with counts and costs. What is on an invoice is never shown here.</p>
      <Monitor report={report} />

      <h2>Now</h2>
      <Tiles>
        <Tile label="Companies" value={companies.length} />
        <Tile label="Waiting for review" value={sum("inReview")} />
        <Tile label="Could not read" value={sum("failed")} />
        <Tile label="Paused by a limit" value={sum("paused")} />
      </Tiles>

      <h2>This month</h2>
      <Tiles>
        <Tile label="Invoices added" value={sum("added")} />
        <Tile
          label="Approved without changes"
          value={partOf(sum("approvedUnchanged"), sum("approved"))}
          note={sum("approved") ? `${sum("approvedUnchanged")} of ${sum("approved")}` : "Nothing approved yet"}
        />
        <Tile
          label="AI cost"
          value={dollars(aiCostUsd)}
          note={limits ? `Everyone's limit: ${dollars(limits.total)}` : "No limit is set here"}
        />
      </Tiles>

      <h2 id="companies">Companies</h2>
      {companies.length === 0 ? (
        <p className="empty">No companies yet. Add the first one below.</p>
      ) : (
        <table className="list" aria-labelledby="companies">
          <thead>
            <tr>
              <th scope="col">Company</th>
              <th scope="col" className="amount">
                Added this month
              </th>
              <th scope="col" className="amount">
                To review
              </th>
              <th scope="col" className="amount">
                Could not read
              </th>
              <th scope="col" className="amount">
                Approved without changes
              </th>
              <th scope="col" className="amount">
                AI cost
              </th>
              <th scope="col">Last invoice</th>
            </tr>
          </thead>
          <tbody>
            {companies.map((c) => (
              <tr key={c.id}>
                <td>
                  <Link href={`/admin/${c.id}`}>{c.name}</Link>
                  <span className="sub">{contact(c)}</span>
                </td>
                <td data-label="Added this month" className="amount">
                  {c.added}
                </td>
                <td data-label="To review" className="amount">
                  {c.inReview}
                </td>
                <td data-label="Could not read" className="amount">
                  {c.failed}
                </td>
                <td data-label="Approved without changes" className="amount">
                  {partOf(c.approvedUnchanged, c.approved)}
                </td>
                <td data-label="AI cost" className="amount">
                  {dollars(c.aiCostUsd)}
                </td>
                <td data-label="Last invoice">{c.lastAddedAt ? ago(c.lastAddedAt) : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <section className="card add-company">
        <h2>Add a company</h2>
        <AddCompany />
      </section>
    </>
  );
}

function contact(c: CompanyRow): string {
  if (c.people > 0) return c.owners.join(", ");
  return c.invited ? `${c.invited}, invited but not joined yet` : "Nobody has joined. The invitation ran out.";
}

function Monitor({ report }: { report: MonitorReport }) {
  switch (report.state) {
    case "ok":
      return <p className="notice notice-good">Everything works. Last checked {report.minutesAgo} min ago.</p>;
    case "problems":
      return (
        <div role="alert" className="notice notice-bad">
          <strong>{report.problems.length === 1 ? "1 problem" : `${report.problems.length} problems`}</strong>
          <ul>
            {report.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      );
    case "silent":
      return (
        <p role="alert" className="notice notice-bad">
          The automatic checks stopped {report.minutesAgo} min ago. Is the monitor running?
        </p>
      );
    case "missing":
      return <p className="notice">The automatic checks do not run here, so problems are not shown.</p>;
  }
}
