"use client";

import { useState } from "react";
import { callApi } from "../../_ui/api";
import { Field, SimpleForm } from "../../_ui/form";

export function Account({ companyName }: { companyName: string }) {
  const [deleting, setDeleting] = useState(false);
  return (
    <section className="card">
      <h2>Your data</h2>
      <p>Download every invoice with its original file, values, corrections and history, as one ZIP file.</p>
      {/* A plain form, so the browser saves a large file straight to disk. */}
      <form method="post" action="/api/account/export">
        <button type="submit" className="button">
          Download everything
        </button>
      </form>

      <h3>Delete this account</h3>
      <p>
        This removes all invoices, files and people of {companyName} right away. It cannot be undone. Copies in our backups
        disappear when those backups expire.
      </p>
      {deleting ? (
        <>
          <SimpleForm
            button="Delete everything for good"
            onSubmit={async (values) => {
              const response = await callApi("/api/account/delete", "POST", values);
              if (!response.ok) return response.error;
              window.location.assign("/sign-in");
              return null;
            }}
          >
            <Field label={`Type the company name: ${companyName}`} name="companyName" required autoComplete="off" />
            <Field label="Your password" name="password" type="password" required autoComplete="current-password" />
          </SimpleForm>
          <button type="button" className="button" onClick={() => setDeleting(false)}>
            Keep the account
          </button>
        </>
      ) : (
        <button type="button" className="button button-bad" onClick={() => setDeleting(true)}>
          Delete the account…
        </button>
      )}
    </section>
  );
}
