"use client";

/** Downloads approved invoices as one file. Returns an error message, or null when it worked. */
export async function downloadExport(documentIds: string[], format: "CSV" | "JSON"): Promise<string | null> {
  try {
    const res = await fetch("/api/exports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ documentIds, format }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      return body?.error ?? "The export did not work. Please try again.";
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await res.blob());
    link.download = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "invoices";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    return null;
  } catch {
    return "No connection. Check your internet and try again.";
  }
}
