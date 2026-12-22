import { getFile } from "@dep/storage";
import { notFound } from "./http";

/** Sends a stored file in a way that stops the browser from ever running it as a page. */
export async function fileResponse(key: string, contentType: string, download?: string): Promise<Response> {
  let content: Buffer;
  try {
    content = await getFile(key);
  } catch {
    throw notFound();
  }
  return new Response(new Uint8Array(content), { headers: fileHeaders(contentType, download) });
}

export function fileHeaders(contentType: string, download?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };
  if (download) {
    const ascii = download.replace(/[^\w. ()-]/g, "_");
    headers["Content-Disposition"] = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(download).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
  }
  return headers;
}
