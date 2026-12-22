import type { Metadata } from "next";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in" };

export default function SignInPage() {
  return (
    <>
      <h1>Sign in</h1>
      <SignInForm />
      <p className="hint">Accounts are by invitation. Ask your company’s owner if you need one.</p>
    </>
  );
}
