"use client";

import Link from "next/link";
import { useState } from "react";
import { callApi } from "../../_ui/api";
import { Field, SimpleForm } from "../../_ui/form";

export function ForgotPasswordForm() {
  const [sent, setSent] = useState(false);
  if (sent) {
    return (
      <p role="status" className="notice notice-good">
        If that address has an account, we have emailed it a link. It works for 30 minutes.
      </p>
    );
  }
  return (
    <SimpleForm
      button="Email me a link"
      onSubmit={async ({ email }) => {
        const result = await callApi("/api/auth/forgot-password", "POST", { email });
        if (!result.ok) return result.error;
        setSent(true);
        return null;
      }}
    >
      <Field label="Email" name="email" type="email" autoComplete="username" required autoFocus />
      <Link href="/sign-in">Back to sign in</Link>
    </SimpleForm>
  );
}
