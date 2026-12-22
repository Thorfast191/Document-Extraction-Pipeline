"use client";

import { callApi } from "../_ui/api";

export function SignOutButton() {
  return (
    <button
      type="button"
      className="button"
      onClick={async () => {
        await callApi("/api/auth/sign-out", "POST");
        window.location.assign("/sign-in");
      }}
    >
      Sign out
    </button>
  );
}
