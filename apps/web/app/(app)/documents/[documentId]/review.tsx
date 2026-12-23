"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { issueText, statusGroup } from "../../../../lib/display";
import type { DocumentDetail, ValueDetail } from "../../../../lib/documents";
import { callApi } from "../../../_ui/api";
import { downloadExport } from "../../../_ui/download";
import { StatusBadge } from "../../../_ui/status-badge";
import { DocumentViewer } from "./document-viewer";
import { ValueInput } from "./value-input";

interface Neighbours {
  previous: string | null;
  next: string | null;
}

export function Review({ initial, neighbours }: { initial: DocumentDetail; neighbours: Neighbours }) {
  const router = useRouter();
  const [doc, setDoc] = useState(initial);
  const [selected, setSelected] = useState<ValueDetail | null>(null);
  const [message, setMessage] = useState<{ good: boolean; text: string } | null>(null);
  const [confirmIssues, setConfirmIssues] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const group = statusGroup(doc.status);
  const editable = group === "review";
  const path = `/api/documents/${doc.id}`;

  const reload = useCallback(async () => {
    const result = await callApi<DocumentDetail>(path, "GET");
    if (result.ok) setDoc(result.data);
  }, [path]);

  useEffect(() => {
    if (group !== "reading") return;
    const timer = setInterval(reload, 3_000);
    return () => clearInterval(timer);
  }, [group, reload]);

  const save = useCallback(
    async (value: ValueDetail, text: string): Promise<boolean> => {
      const result = await callApi(`${path}/corrections`, "POST", { valueId: value.id, value: text });
      if (result.ok) {
        setConfirmIssues(false);
        setMessage({ good: true, text: `${value.label} saved.` });
        await reload();
      } else {
        setMessage({ good: false, text: result.error });
      }
      return result.ok;
    },
    [path, reload],
  );

  const act = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    await action();
    setBusy(false);
  }, []);

  const approve = useCallback(
    () =>
      act(async () => {
        const result = await callApi(`${path}/approve`, "POST", { acknowledgeIssues: confirmIssues });
        if (result.ok) {
          if (neighbours.next ?? neighbours.previous) router.push(`/documents/${neighbours.next ?? neighbours.previous}`);
          else {
            setMessage({ good: true, text: "Approved. Nothing else is waiting for review." });
            await reload();
          }
        } else if (result.details.needsAcknowledgement) {
          setConfirmIssues(true);
          await reload();
        } else {
          setMessage({ good: false, text: result.error });
        }
      }),
    [act, confirmIssues, neighbours, path, reload, router],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && editable && !busy) {
        e.preventDefault();
        // Leaving the field saves it first; approval follows once that has been sent.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        setTimeout(approve, 0);
      } else if (e.altKey && e.code === "KeyN" && neighbours.next) {
        e.preventDefault();
        router.push(`/documents/${neighbours.next}`);
      } else if (e.altKey && e.code === "KeyP" && neighbours.previous) {
        e.preventDefault();
        router.push(`/documents/${neighbours.previous}`);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [approve, busy, editable, neighbours, router]);

  const flagged = new Set(doc.issues.flatMap((i) => i.fieldKeys));
  const columns = doc.lineItems[0]?.values ?? [];

  return (
    <>
      <div className="heading">
        <div>
          <Link href="/">All invoices</Link>
          <h1>{doc.fileName}</h1>
        </div>
        <StatusBadge status={doc.status} />
        <nav aria-label="Invoices waiting for review" className="pager">
          <NeighbourLink id={neighbours.previous}>Previous</NeighbourLink>
          <NeighbourLink id={neighbours.next}>Next</NeighbourLink>
        </nav>
      </div>

      <div className="review">
        <DocumentViewer pages={doc.pages} selected={selected} fileName={doc.fileName} />

        <section className="panel" aria-label="Details read from this invoice">
          {group === "reading" && (
            <p role="status" className="notice">
              {doc.status === "PAUSED" ? doc.failureReason : "This invoice is being read. This page updates by itself."}
            </p>
          )}
          {group === "failed" && (
            <div className="notice notice-bad">
              <p>{doc.failureReason ?? "This file could not be read."}</p>
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    const result = await callApi(`${path}/retry`, "POST");
                    if (!result.ok) setMessage({ good: false, text: result.error });
                    await reload();
                  })
                }
              >
                Try again
              </button>
            </div>
          )}
          {group === "approved" && (
            <p className="notice notice-good">
              {doc.approvedBy ? `Approved by ${doc.approvedBy}.` : "Approved automatically: every check passed."}
            </p>
          )}

          {doc.issues.length > 0 && editable && (
            <div className="notice notice-warn">
              <strong>Please check</strong>
              <ul>
                {doc.issues.map((issue) => (
                  <li key={issue.rule}>{issueText(issue.rule, doc.fields)}</li>
                ))}
              </ul>
            </div>
          )}

          {doc.duplicates.length > 0 && editable && (
            <div className="notice notice-warn">
              <strong>This may be a duplicate</strong>
              <ul>
                {doc.duplicates.map((d) => (
                  <li key={d.id}>
                    <Link href={`/documents/${d.id}`}>{d.fileName}</Link>{" "}
                    {d.reason === "SAME_FILE" ? "is the same file." : "has the same vendor and invoice number."}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {doc.fields.map((field) => (
            <ValueInput
              key={field.id}
              value={field}
              editable={editable}
              checkFailed={flagged.has(field.key)}
              onSelect={setSelected}
              onSave={save}
            />
          ))}

          {doc.lineItems.length > 0 && (
            <>
              <h2>Lines</h2>
              <div className="scroll">
                <table className="lines">
                  <thead>
                    <tr>
                      {columns.map((c) => (
                        <th key={c.key} scope="col">
                          {c.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {doc.lineItems.map((row, index) => (
                      <tr key={row.id}>
                        {row.values.map((cell) => (
                          <td key={cell.id}>
                            <ValueInput
                              compact
                              rowNumber={index + 1}
                              value={cell}
                              editable={editable}
                              checkFailed={false}
                              onSelect={setSelected}
                              onSave={save}
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <div role="status" aria-live="polite">
            {message && <p className={message.good ? "notice notice-good" : "notice notice-bad"}>{message.text}</p>}
          </div>

          {editable && (
            <div className="actions">
              {confirmIssues && (
                <p className="notice notice-warn">
                  {doc.duplicates.length > 0
                    ? "This invoice may already be in your account. Approve only if it is a different one and the values match the document."
                    : "Some checks still fail. Approve only if the values match the document."}
                </p>
              )}
              <button type="button" className="button button-main" disabled={busy} onClick={approve}>
                {confirmIssues ? "Approve anyway" : "Approve"}
              </button>
              <p className="hint">
                Enter saves and moves on. Ctrl or ⌘ + Enter approves. Alt + N and Alt + P open the next and previous invoice.
              </p>
            </div>
          )}

          <div className="actions">
            {group === "approved" && (
              <>
                {(["CSV", "JSON"] as const).map((format) => (
                  <button
                    key={format}
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        const error = await downloadExport([doc.id], format);
                        if (error) setMessage({ good: false, text: error });
                      })
                    }
                  >
                    Download {format}
                  </button>
                ))}
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      const result = await callApi(`${path}/reopen`, "POST");
                      if (!result.ok) setMessage({ good: false, text: result.error });
                      await reload();
                    })
                  }
                >
                  Reopen to correct
                </button>
              </>
            )}
            <a className="button" href={`${path}/file`}>
              Original file
            </a>
            {confirmDelete ? (
              <>
                <button
                  type="button"
                  className="button button-bad"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      const result = await callApi(path, "DELETE");
                      if (result.ok) router.push("/");
                      else setMessage({ good: false, text: result.error });
                    })
                  }
                >
                  Delete for good
                </button>
                <button type="button" className="button" onClick={() => setConfirmDelete(false)}>
                  Keep it
                </button>
              </>
            ) : (
              <button type="button" className="button" onClick={() => setConfirmDelete(true)}>
                Delete…
              </button>
            )}
          </div>
        </section>
      </div>
    </>
  );
}

function NeighbourLink({ id, children }: { id: string | null; children: string }) {
  return id ? (
    <Link className="button" href={`/documents/${id}`}>
      {children}
    </Link>
  ) : (
    <span className="button" aria-disabled="true">
      {children}
    </span>
  );
}
