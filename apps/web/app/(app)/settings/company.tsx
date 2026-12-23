"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { callApi } from "../../_ui/api";
import { Field, SimpleForm } from "../../_ui/form";

export function Company({ isOwner, name, readThisMonth }: { isOwner: boolean; name: string; readThisMonth: number }) {
  const router = useRouter();
  const [saved, setSaved] = useState(false);
  return (
    <section className="card">
      <h2>Company</h2>
      {isOwner ? (
        <SimpleForm
          button="Save name"
          onSubmit={async ({ companyName }) => {
            setSaved(false);
            const response = await callApi("/api/account", "PATCH", { companyName });
            if (!response.ok) return response.error;
            setSaved(true);
            router.refresh();
            return null;
          }}
        >
          <Field label="Company name" name="companyName" defaultValue={name} required maxLength={100} />
        </SimpleForm>
      ) : (
        <p>{name}</p>
      )}
      <p role="status">{saved && "Name saved."}</p>
      <p>
        Invoices read this month: <strong>{readThisMonth}</strong>
      </p>
    </section>
  );
}
