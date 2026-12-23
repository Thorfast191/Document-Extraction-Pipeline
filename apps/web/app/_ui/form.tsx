"use client";

import { useId, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from "react";

export function Field({ label, hint, ...input }: { label: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
      {hint && (
        <p id={`${id}-hint`} className="hint">
          {hint}
        </p>
      )}
    </div>
  );
}

/** A form that shows progress and any problem. `onSubmit` returns an error message, or null when it worked. */
export function SimpleForm({
  button,
  children,
  onSubmit,
}: {
  button: string;
  children: ReactNode;
  onSubmit: (values: Record<string, string>) => Promise<string | null>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const values = Object.fromEntries([...new FormData(e.currentTarget)].map(([k, v]) => [k, String(v)]));
    setError(await onSubmit(values));
    setBusy(false);
  }

  return (
    // method="post" keeps a password out of the address bar if the page has not finished loading.
    <form onSubmit={submit} method="post" className="stack">
      {children}
      {error && (
        <p role="alert" className="notice notice-bad">
          {error}
        </p>
      )}
      <button type="submit" className="button button-main" disabled={busy}>
        {busy ? "Please wait…" : button}
      </button>
    </form>
  );
}
