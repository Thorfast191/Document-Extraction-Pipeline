"use client";

import { useEffect, useState } from "react";
import { callApi, type ApiResult } from "../../_ui/api";
import { Field, SimpleForm } from "../../_ui/form";
import { useLinkToken } from "../../_ui/use-link-token";

interface Invitation {
  companyName: string;
  email: string;
}

export function AcceptInvitation() {
  const token = useLinkToken();
  const [invitation, setInvitation] = useState<ApiResult<Invitation>>();

  useEffect(() => {
    if (token) void callApi<Invitation>("/api/invitations/lookup", "POST", { token }).then(setInvitation);
  }, [token]);

  if (token === null) return <p className="notice notice-bad">This link is incomplete. Open the full link from your invitation.</p>;
  if (!invitation) return <p>Loading…</p>;
  if (!invitation.ok) return <p className="notice notice-bad">{invitation.error}</p>;

  const { companyName, email } = invitation.data;
  return (
    <>
      <p>
        You are joining <strong>{companyName}</strong> as {email}.
      </p>
      <SimpleForm
        button="Create account"
        onSubmit={async ({ name, password }) => {
          const result = await callApi("/api/invitations/accept", "POST", { token, name, password });
          if (!result.ok) return result.error;
          window.location.assign("/");
          return null;
        }}
      >
        <input type="hidden" name="username" value={email} autoComplete="username" readOnly />
        <Field label="Your name" name="name" autoComplete="name" required maxLength={100} autoFocus />
        <Field label="Password" name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} hint="At least 12 characters. A few unrelated words work well." />
      </SimpleForm>
    </>
  );
}
