"use client";

import Link from "next/link";
import { useState } from "react";
import { callApi } from "../../_ui/api";
import { Field, SimpleForm } from "../../_ui/form";
import { useLinkToken } from "../../_ui/use-link-token";

export function ResetPasswordForm() {
  const token = useLinkToken();
  const [done, setDone] = useState(false);

  if (token === undefined) return <p>Loading…</p>;
  if (done) {
    return (
      <>
        <p role="status" className="notice notice-good">
          Your password is changed. You have been signed out everywhere.
        </p>
        <Link href="/sign-in">Sign in</Link>
      </>
    );
  }
  if (!token) {
    return (
      <>
        <p className="notice notice-bad">This link is incomplete.</p>
        <Link href="/forgot-password">Ask for a new link</Link>
      </>
    );
  }
  return (
    <SimpleForm
      button="Save password"
      onSubmit={async ({ newPassword }) => {
        const result = await callApi("/api/auth/reset-password", "POST", { token, newPassword });
        if (!result.ok) return result.error;
        setDone(true);
        return null;
      }}
    >
      <Field label="New password" name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} hint="At least 12 characters. A few unrelated words work well." autoFocus />
    </SimpleForm>
  );
}
