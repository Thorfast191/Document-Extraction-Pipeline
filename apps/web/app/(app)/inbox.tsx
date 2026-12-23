"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { groupLabel, STATUS_GROUPS, statusGroup, type StatusGroup } from "../../lib/display";
import type { DocumentList } from "../../lib/documents";
import { callApi } from "../_ui/api";
import { downloadExport } from "../_ui/download";
import { StatusBadge } from "../_ui/status-badge";
import { UploadArea } from "./upload-area";

export function Inbox({ initial, initialGroup }: { initial: DocumentList; initialGroup: StatusGroup | null }) {
  const [list, setList] = useState(initial);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState(initialGroup);
  const [page, setPage] = useState(1);
  const [problem, setProblem] = useState<string | null>(null);
  /** Approved invoices ticked for export. Kept while moving between pages and filters. */
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    const params = new URLSearchParams({ q: query, page: String(page), ...(group ? { status: group } : {}) });
    const result = await callApi<DocumentList>(`/api/documents?${params}`, "GET");
    // An older, slower answer must not replace a newer one.
    if (request !== latest.current) return;
    if (result.ok) setList(result.data);
    setProblem(result.ok ? null : result.error);
  }, [query, group, page]);

  const reading = list.counts.reading > 0;
  useEffect(() => {
    const first = setTimeout(load, 200);
    const timer = setInterval(() => document.visibilityState === "visible" && void load(), reading ? 3_000 : 20_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load, reading]);

  const approvedHere = list.rows.filter((row) => statusGroup(row.status) === "approved").map((row) => row.id);
  const allChosen = approvedHere.length > 0 && approvedHere.every((id) => chosen.has(id));
  const choose = (ids: string[], on: boolean) =>
    setChosen((before) => {
      const next = new Set(before);
      for (const id of ids) if (on) next.add(id); else next.delete(id);
      return next;
    });

  async function retry(id: string) {
    const result = await callApi(`/api/documents/${id}/retry`, "POST");
    await load();
    if (!result.ok) setProblem(result.error);
  }

  async function download(format: "CSV" | "JSON") {
    setBusy(true);
    const error = await downloadExport([...chosen], format);
    setProblem(error);
    if (!error) setChosen(new Set());
    setBusy(false);
  }

  const total = Object.values(list.counts).reduce((a, b) => a + b, 0);
  const filtered = query !== "" || group !== null;

  return (
    <>
      <h1>Invoices</h1>
      <UploadArea onUploaded={load} />

      <div className="toolbar">
        <div className="tabs" role="group" aria-label="Filter by status">
          {[null, ...STATUS_GROUPS].map((g) => (
            <button
              key={g ?? "all"}
              type="button"
              aria-pressed={group === g}
              onClick={() => {
                setGroup(g);
                setPage(1);
              }}
            >
              {g ? groupLabel(g) : "All"} <span className="count">{g ? list.counts[g] : total}</span>
            </button>
          ))}
        </div>
        <input
          type="search"
          aria-label="Search by vendor, invoice number or file name"
          placeholder="Vendor, number or file name"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
        />
      </div>

      {problem && (
        <p role="alert" className="notice notice-bad">
          {problem}
        </p>
      )}

      {chosen.size > 0 && (
        <div className="notice chosen" role="status">
          <span>{chosen.size === 1 ? "1 invoice selected" : `${chosen.size} invoices selected`}</span>
          <button type="button" className="button button-main" disabled={busy} onClick={() => download("CSV")}>
            Download CSV
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => download("JSON")}>
            Download JSON
          </button>
          <button type="button" className="button" onClick={() => setChosen(new Set())}>
            Clear
          </button>
        </div>
      )}

      {list.rows.length === 0 ? (
        <p className="empty">
          {filtered ? "No invoices match. Try another search or filter." : "No invoices yet. Add your first one above."}
        </p>
      ) : (
        <table className="list">
          <thead>
            <tr>
              <th scope="col" className="tick">
                {approvedHere.length > 0 && (
                  <input
                    type="checkbox"
                    aria-label="Select all approved invoices on this page"
                    checked={allChosen}
                    onChange={(e) => choose(approvedHere, e.target.checked)}
                  />
                )}
              </th>
              <th scope="col">Invoice</th>
              <th scope="col">Number</th>
              <th scope="col" className="amount">
                Total
              </th>
              <th scope="col">Added</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {list.rows.map((row) => (
              <tr key={row.id}>
                <td className="tick">
                  {statusGroup(row.status) === "approved" && (
                    <input
                      type="checkbox"
                      aria-label={`Select ${row.vendor ?? row.fileName}`}
                      checked={chosen.has(row.id)}
                      onChange={(e) => choose([row.id], e.target.checked)}
                    />
                  )}
                </td>
                <td>
                  <Link href={`/documents/${row.id}`}>{row.vendor ?? row.fileName}</Link>
                  {row.vendor && <span className="sub">{row.fileName}</span>}
                  {statusGroup(row.status) === "failed" && (
                    <>
                      <span className="sub bad">{row.failureReason}</span>
                      <button type="button" className="button" aria-label={`Try ${row.fileName} again`} onClick={() => retry(row.id)}>
                        Try again
                      </button>
                    </>
                  )}
                  {row.status === "PAUSED" && <span className="sub">{row.failureReason}</span>}
                </td>
                <td data-label="Number">{row.invoiceNumber ?? "–"}</td>
                <td data-label="Total" className="amount">
                  {row.total ?? "–"}
                </td>
                <td data-label="Added">
                  <time dateTime={row.uploadedAt} suppressHydrationWarning>
                    {new Date(row.uploadedAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}
                  </time>
                </td>
                <td>
                  <StatusBadge status={row.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {list.pageCount > 1 && (
        <nav className="pager" aria-label="Pages">
          <button type="button" className="button" disabled={list.page <= 1} onClick={() => setPage(list.page - 1)}>
            Previous
          </button>
          <span>
            Page {list.page} of {list.pageCount}
          </span>
          <button type="button" className="button" disabled={list.page >= list.pageCount} onClick={() => setPage(list.page + 1)}>
            Next
          </button>
        </nav>
      )}
    </>
  );
}
