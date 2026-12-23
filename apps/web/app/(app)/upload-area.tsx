"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { callApi } from "../_ui/api";

interface Upload {
  id: number;
  name: string;
  state: "waiting" | "sending" | "done" | "failed";
  error?: string;
  /** Set when this exact file is already in the account. */
  duplicate?: { file: File; of: { id: string; fileName: string } };
}

/** Sent one after another, so a slow connection finishes files instead of failing all of them. */
export function UploadArea({ onUploaded }: { onUploaded: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const nextId = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [dragging, setDragging] = useState(false);

  const update = (id: number, change: Partial<Upload>) =>
    setUploads((all) => all.map((u) => (u.id === id ? { ...u, ...change } : u)));

  function add(files: File[], allowDuplicate = false) {
    const added = files.map((file) => ({ file, id: nextId.current++ }));
    setUploads((all) => [
      ...all.filter((u) => u.state !== "done"),
      ...added.map(({ file, id }) => ({ id, name: file.name, state: "waiting" as const })),
    ]);
    for (const { file, id } of added) {
      queue.current = queue.current.then(async () => {
        update(id, { state: "sending" });
        const form = new FormData();
        form.set("file", file);
        if (allowDuplicate) form.set("allowDuplicate", "yes");
        const result = await callApi("/api/documents", "POST", form);
        const of = result.ok ? undefined : (result.details.duplicateOf as { id: string; fileName: string } | undefined);
        update(id, result.ok ? { state: "done" } : { state: "failed", error: result.error, duplicate: of && { file, of } });
        if (result.ok) await onUploaded();
      });
    }
  }

  function addAnyway({ id, duplicate }: Upload) {
    if (!duplicate) return;
    setUploads((all) => all.filter((u) => u.id !== id));
    add([duplicate.file], true);
  }

  const done = uploads.filter((u) => u.state === "done").length;
  const failed = uploads.filter((u) => u.state === "failed");

  return (
    <section
      className={dragging ? "drop drop-over" : "drop"}
      aria-label="Add invoices"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        add([...e.dataTransfer.files]);
      }}
    >
      <p>
        Drop invoices here, or{" "}
        <button type="button" className="button button-main" onClick={() => input.current?.click()}>
          Choose files
        </button>
      </p>
      <p className="hint">PDF, JPG or PNG. Up to 20 MB and 20 pages each.</p>
      <input
        ref={input}
        type="file"
        hidden
        multiple
        accept="application/pdf,image/jpeg,image/png"
        aria-label="Choose invoice files"
        onChange={(e) => {
          add([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      <p role="status">{uploads.length > 0 && `${done} of ${uploads.length} files added.`}</p>
      {failed.length > 0 && (
        <ul className="problems">
          {failed.map((u) => (
            <li key={u.id}>
              <strong>{u.name}</strong>: {u.error}
              {u.duplicate && (
                <>
                  {" "}
                  <Link href={`/documents/${u.duplicate.of.id}`}>See {u.duplicate.of.fileName}</Link>{" "}
                  <button type="button" className="button" onClick={() => addAnyway(u)}>
                    Add it again anyway
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
