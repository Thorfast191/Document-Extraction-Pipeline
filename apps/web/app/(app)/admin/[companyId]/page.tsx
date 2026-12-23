import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ago, dollars, partOf } from "../../../../lib/display";
import { adminOverview } from "../../../../lib/operator";
import { requirePageSession } from "../../../../lib/session";
import { Tile, Tiles } from "../../../_ui/tiles";
import { AiLimit, InviteOwner } from "../forms";

export const metadata: Metadata = { title: "Company · Admin" };

export default async function AdminCompanyPage({ params }: { params: Promise<{ companyId: string }> }) {
  const session = await requirePageSession();
  if (!session.isOperator) notFound();
  const { companyId } = await params;
  const { companies, limits } = await adminOverview();
  const company = companies.find((c) => c.id === companyId);
  if (!company) notFound();

  return (
    <>
      <p>
        <Link href="/admin">All companies</Link>
      </p>
      <h1>{company.name}</h1>
      <p>
        {company.people === 0 ? "Nobody has joined yet" : company.people === 1 ? "1 person" : `${company.people} people`}
        {company.owners.length > 0 && <>, owned by {company.owners.join(", ")}</>}. Added {ago(company.createdAt)}.
      </p>

      <h2>This month</h2>
      <Tiles>
        <Tile label="Invoices added" value={company.added} note={`${company.invoices} in total`} />
        <Tile
          label="Approved without changes"
          value={partOf(company.approvedUnchanged, company.approved)}
          note={company.approved ? `${company.approvedUnchanged} of ${company.approved}` : "Nothing approved yet"}
        />
        <Tile
          label="AI cost"
          value={dollars(company.aiCostUsd)}
          note={company.aiDocuments ? `${dollars(company.aiCostUsd / company.aiDocuments)} per invoice read` : "Nothing read yet"}
        />
      </Tiles>

      <h2>Now</h2>
      <Tiles>
        <Tile label="Waiting for review" value={company.inReview} />
        <Tile label="Could not read" value={company.failed} />
        <Tile label="Paused by a limit" value={company.paused} />
        <Tile label="Last invoice" value={company.lastAddedAt ? ago(company.lastAddedAt) : "–"} />
      </Tiles>

      {company.people === 0 && (
        <section className="card">
          <h2>Invite the owner</h2>
          <p>
            {company.invited
              ? `${company.invited} has not joined yet. A new invitation replaces the earlier one.`
              : "The invitation ran out. Send a new one."}
          </p>
          <InviteOwner companyId={company.id} email={company.invited ?? ""} />
        </section>
      )}

      <section className="card">
        <h2>Monthly AI limit</h2>
        <p>
          When it is reached, new invoices wait until the limit is raised or the next month starts. 0 stops reading at once.
          {limits && ` The normal limit is ${dollars(limits.perBusiness)}.`}
        </p>
        <AiLimit companyId={company.id} limitUsd={company.ownLimitUsd} />
      </section>
    </>
  );
}
