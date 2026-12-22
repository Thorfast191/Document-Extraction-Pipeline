"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { callApi } from "../../_ui/api";
import { Field, SimpleForm } from "../../_ui/form";

type Role = "OWNER" | "REVIEWER";
const ROLE_LABEL: Record<Role, string> = { OWNER: "Owner", REVIEWER: "Reviewer" };

export function Team({
  isOwner,
  ownUserId,
  members,
  invitations,
}: {
  isOwner: boolean;
  ownUserId: string;
  members: Array<{ userId: string; name: string; email: string; role: Role }>;
  invitations: Array<{ id: string; email: string; role: Role }>;
}) {
  const router = useRouter();
  const [result, setResult] = useState<{ email: string; url?: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function remove(path: string) {
    const response = await callApi(path, "DELETE");
    setProblem(response.ok ? null : response.error);
    setRemoving(null);
    router.refresh();
  }

  return (
    <section className="card">
      <h2>Team</h2>
      <ul className="people">
        {members.map((m) => (
          <li key={m.userId}>
            <span>
              <strong>{m.name}</strong> <span className="sub">{m.email}</span>
            </span>
            <span>{ROLE_LABEL[m.role]}</span>
            {isOwner && m.userId !== ownUserId && (
              <button
                type="button"
                className={removing === m.userId ? "button button-bad" : "button"}
                onClick={() => (removing === m.userId ? remove(`/api/team/members/${m.userId}`) : setRemoving(m.userId))}
              >
                {removing === m.userId ? `Yes, remove ${m.name}` : "Remove"}
              </button>
            )}
          </li>
        ))}
        {invitations.map((i) => (
          <li key={i.id}>
            <span>
              {i.email} <span className="sub">Invited, not joined yet</span>
            </span>
            <span>{ROLE_LABEL[i.role]}</span>
            {isOwner && (
              <button type="button" className="button" onClick={() => remove(`/api/team/invitations/${i.id}`)}>
                Cancel invitation
              </button>
            )}
          </li>
        ))}
      </ul>
      {problem && (
        <p role="alert" className="notice notice-bad">
          {problem}
        </p>
      )}

      {isOwner && (
        <>
          <h3>Invite someone</h3>
          <SimpleForm
            button="Send invitation"
            onSubmit={async ({ email, role }) => {
              setResult(null);
              const response = await callApi<{ emailed: boolean; url?: string }>("/api/team/invitations", "POST", { email, role });
              if (!response.ok) return response.error;
              setResult({ email: email ?? "", url: response.data.url });
              router.refresh();
              return null;
            }}
          >
            <Field label="Email" name="email" type="email" required />
            <div className="field">
              <label htmlFor="role">Role</label>
              <select id="role" name="role" defaultValue="REVIEWER">
                <option value="REVIEWER">Reviewer: works on invoices</option>
                <option value="OWNER">Owner: also manages the team and the account</option>
              </select>
            </div>
          </SimpleForm>
          {result && (
            <div role="status" className="notice notice-good">
              {result.url ? (
                <>
                  <p>Email is not set up, so send this link to {result.email} yourself. It works once, for 7 days.</p>
                  <input readOnly value={result.url} aria-label="Invitation link" onFocus={(e) => e.target.select()} />
                </>
              ) : (
                <p>Invitation sent to {result.email}.</p>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
