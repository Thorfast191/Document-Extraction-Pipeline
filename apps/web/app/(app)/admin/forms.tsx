"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { NewCompany } from "../../../lib/operator";
import { callApi } from "../../_ui/api";
import { Field, SimpleForm } from "../../_ui/form";

interface Sent {
  email: string;
  url?: string;
}

function InvitationSent({ sent }: { sent: Sent | null }) {
  if (!sent) return null;
  return (
    <div role="status" className="notice notice-good">
      {sent.url ? (
        <>
          <p>Email is not set up, so send this link to {sent.email} yourself. It works once, for 7 days.</p>
          <input readOnly value={sent.url} aria-label="Invitation link" onFocus={(e) => e.target.select()} />
        </>
      ) : (
        <p>Invitation sent to {sent.email}.</p>
      )}
    </div>
  );
}

export function AddCompany() {
  const router = useRouter();
  const [sent, setSent] = useState<Sent | null>(null);
  return (
    <div className="stack">
      <SimpleForm
        button="Add and invite the owner"
        onSubmit={async ({ name, ownerEmail = "" }) => {
          setSent(null);
          const response = await callApi<NewCompany>("/api/admin/companies", "POST", { name, ownerEmail });
          if (!response.ok) return response.error;
          setSent({ email: ownerEmail, url: response.data.url });
          router.refresh();
          return null;
        }}
      >
        <Field label="Company name" name="name" required maxLength={100} />
        <Field label="Owner's email" name="ownerEmail" type="email" required />
      </SimpleForm>
      <InvitationSent sent={sent} />
    </div>
  );
}

export function InviteOwner({ companyId, email: current }: { companyId: string; email: string }) {
  const router = useRouter();
  const [sent, setSent] = useState<Sent | null>(null);
  return (
    <div className="stack">
      <SimpleForm
        button="Send a new invitation"
        onSubmit={async ({ email = "" }) => {
          setSent(null);
          const response = await callApi<NewCompany>(`/api/admin/companies/${companyId}/invitation`, "POST", { email });
          if (!response.ok) return response.error;
          setSent({ email, url: response.data.url });
          router.refresh();
          return null;
        }}
      >
        <Field label="Owner's email" name="email" type="email" required defaultValue={current} />
      </SimpleForm>
      <InvitationSent sent={sent} />
    </div>
  );
}

export function AiLimit({ companyId, limitUsd }: { companyId: string; limitUsd: number | null }) {
  const router = useRouter();
  const [saved, setSaved] = useState(false);
  return (
    <>
      <SimpleForm
        button="Save limit"
        onSubmit={async ({ limit = "" }) => {
          setSaved(false);
          const monthlyLimitUsd = limit.trim() === "" ? null : Number(limit);
          const response = await callApi(`/api/admin/companies/${companyId}`, "PATCH", { monthlyLimitUsd });
          if (!response.ok) return response.error;
          setSaved(true);
          router.refresh();
          return null;
        }}
      >
        <Field
          label="US dollars per month"
          hint="Leave it empty for the normal limit."
          name="limit"
          type="number"
          min={0}
          max={100000}
          step="0.01"
          defaultValue={limitUsd ?? ""}
        />
      </SimpleForm>
      <p role="status">{saved && "Limit saved."}</p>
    </>
  );
}
