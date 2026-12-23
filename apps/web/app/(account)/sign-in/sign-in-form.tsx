"use client";

import Link from "next/link";
import { callApi } from "../../_ui/api";
import { Field, SimpleForm } from "../../_ui/form";

export function SignInForm() {
  return (
    <SimpleForm
      button="Sign in"
      onSubmit={async ({ email, password }) => {
        const result = await callApi("/api/auth/sign-in", "POST", { email, password });
        if (!result.ok) return result.error;
        window.location.assign("/");
        return null;
      }}
    >
      <Field label="Email" name="email" type="email" autoComplete="username" required autoFocus />
      <Field label="Password" name="password" type="password" autoComplete="current-password" required />
      <Link href="/forgot-password">Forgot your password?</Link>
    </SimpleForm>
  );
}
