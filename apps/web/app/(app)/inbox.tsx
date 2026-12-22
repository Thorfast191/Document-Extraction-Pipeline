"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { groupLabel, STATUS_GROUPS, statusGroup, type StatusGroup } from "../../lib/display";
import type { DocumentList } from "../../lib/documents";
import { callApi } from "../_ui/api";
import { StatusBadge } from "../_ui/status-badge";
import { UploadArea } from "./upload-area";

export function Inbox({ initial }: { initial: DocumentList }) {
  const [list, setList] = useState(initial);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<StatusGroup | null>(null);
  const [page, setPage] = useState(1);
  const [problem, setProblem] = useState<string | null>(null);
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

      {list.rows.length === 0 ? (
        <p className="empty">
          {filtered ? "No invoices match. Try another search or filter." : "No invoices yet. Add your first one above."}
        </p>
      ) : (
        <table className="list">
          <thead>
            <tr>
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
                <td>
                  <Link href={`/documents/${row.id}`}>{row.vendor ?? row.fileName}</Link>
                  {row.vendor && <span className="sub">{row.fileName}</span>}
                  {statusGroup(row.status) === "failed" && <span className="sub bad">{row.failureReason}</span>}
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
