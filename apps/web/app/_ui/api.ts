"use client";

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string; details: Record<string, unknown> };

/** Calls one of our own routes and always comes back with something the page can show. */
export async function callApi<T = unknown>(path: string, method: "GET" | "POST" | "PATCH" | "DELETE", body?: unknown): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      ...(body instanceof FormData
        ? { body }
        : body === undefined
          ? {}
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch {
    return { ok: false, status: 0, error: "No connection. Check your internet and try again.", details: {} };
  }
  const data: unknown = await res.json().catch(() => null);
  if (res.ok) return { ok: true, data: data as T };
  if (res.status === 401 && !path.startsWith("/api/auth/")) window.location.assign("/sign-in");
  const details = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const error = typeof details.error === "string" ? details.error : "Something went wrong. Please try again.";
  return { ok: false, status: res.status, error, details };
}
