"use client";

import { useCallback, useEffect, useState, type KeyboardEvent } from "react";

interface FieldData {
  extractionFieldId: string;
  key: string;
  label: string;
  value: string | null;
  grounded: boolean;
  pageNumber: number | null;
  bbox: { x: number; y: number; width: number; height: number } | null;
  neverWrong: boolean;
}

interface PageData {
  pageNumber: number;
  width: number;
  height: number;
  imageUrl: string | null;
}

interface ExtractionDetail {
  extractionId: string;
  documentFilename: string;
  pages: PageData[];
  fields: FieldData[];
}

const DISPLAY_WIDTH = 700;

export default function ReviewWorkspaceClient({
  extractionId,
  tenantId,
  reviewItemId,
}: {
  extractionId: string;
  tenantId: string;
  reviewItemId: string;
}) {
  const [data, setData] = useState<ExtractionDetail | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [draftValue, setDraftValue] = useState("");
  const [savedAt, setSavedAt] = useState<number | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/review/${extractionId}?tenantId=${tenantId}`);
    const json = (await res.json()) as ExtractionDetail;
    setData(json);
  }, [extractionId, tenantId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (data) setDraftValue(data.fields[selectedIndex]?.value ?? "");
  }, [data, selectedIndex]);

  const save = useCallback(
    async (advance: boolean) => {
      if (!data) return;
      const field = data.fields[selectedIndex];
      if (!field) return;

      if (field.value !== draftValue) {
        await fetch("/api/review/correction", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            reviewItemId,
            tenantId,
            extractionFieldId: field.extractionFieldId,
            originalValue: field.value,
            correctedValue: draftValue,
            correctedBy: "web-reviewer",
          }),
        });
        setSavedAt(Date.now());
        await load();
      }
      if (advance) {
        setSelectedIndex((i) => Math.min(i + 1, (data.fields.length || 1) - 1));
      }
    },
    [data, selectedIndex, draftValue, reviewItemId, tenantId, load],
  );

  const onInputKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (!data) return;
      if (e.key === "Enter") {
        e.preventDefault();
        void save(true);
      } else if (e.key === "ArrowDown" && e.altKey) {
        e.preventDefault();
        setSelectedIndex((i) => Math.min(i + 1, data.fields.length - 1));
      } else if (e.key === "ArrowUp" && e.altKey) {
        e.preventDefault();
        setSelectedIndex((i) => Math.max(i - 1, 0));
      }
    },
    [data, save],
  );

  if (!data) return <p style={{ padding: 24 }}>Loading…</p>;

  const field = data.fields[selectedIndex];
  const page = field?.pageNumber
    ? data.pages.find((p) => p.pageNumber === field.pageNumber)
    : data.pages[0];
  const scale = page ? DISPLAY_WIDTH / page.width : 1;

  return (
    <main style={{ display: "flex", gap: 24, padding: 24, fontFamily: "sans-serif" }}>
      <div style={{ position: "relative", width: DISPLAY_WIDTH, flexShrink: 0 }}>
        {page?.imageUrl && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={page.imageUrl}
              alt={`Page ${page.pageNumber}`}
              style={{ width: DISPLAY_WIDTH, display: "block", border: "1px solid #ddd" }}
            />
            {field?.bbox && (
              <div
                style={{
                  position: "absolute",
                  left: field.bbox.x * scale,
                  top: field.bbox.y * scale,
                  width: field.bbox.width * scale,
                  height: field.bbox.height * scale,
                  border: "3px solid #e11d48",
                  boxSizing: "border-box",
                  pointerEvents: "none",
                }}
              />
            )}
          </>
        )}
        {!field?.bbox && field && (
          <p style={{ color: "#b91c1c", fontSize: 13 }}>
            This field is ungrounded — no source location to highlight.
          </p>
        )}
      </div>

      <div style={{ width: 380 }}>
        <h1 style={{ fontSize: 18 }}>{data.documentFilename}</h1>
        <p style={{ color: "#666", fontSize: 13 }}>
          Alt+↓ / Alt+↑ to move between fields, Enter to save and advance.
        </p>
        <ul style={{ listStyle: "none", padding: 0 }}>
          {data.fields.map((f, i) => (
            <li
              key={f.extractionFieldId}
              onClick={() => setSelectedIndex(i)}
              style={{
                padding: 8,
                marginBottom: 4,
                background: i === selectedIndex ? "#eef2ff" : "transparent",
                border: i === selectedIndex ? "1px solid #6366f1" : "1px solid transparent",
                cursor: "pointer",
              }}
            >
              <div style={{ fontSize: 12, color: "#666" }}>
                {f.label}
                {f.neverWrong ? " · must never be wrong" : ""}
                {!f.grounded ? " · UNGROUNDED" : ""}
              </div>
              <div>{f.value ?? <em>not present</em>}</div>
            </li>
          ))}
        </ul>

        {field && (
          <div style={{ marginTop: 16 }}>
            <label style={{ display: "block", fontSize: 12, color: "#666", marginBottom: 4 }}>
              Correct value for {field.label}
            </label>
            <input
              autoFocus
              value={draftValue}
              onChange={(e) => setDraftValue(e.target.value)}
              onKeyDown={onInputKeyDown}
              style={{ width: "100%", padding: 8, fontSize: 14, boxSizing: "border-box" }}
            />
            {savedAt !== null && <p style={{ fontSize: 12, color: "#16a34a" }}>Saved.</p>}
          </div>
        )}
      </div>
    </main>
  );
}
