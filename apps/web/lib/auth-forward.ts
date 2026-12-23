import { NextResponse, type NextRequest } from "next/server";
import { getAuth } from "./auth";
import { appUrl } from "./env";

/**
 * Passes a request to one fixed Better Auth endpoint. The library offers many
 * more endpoints than we need; only the ones forwarded here can be reached.
 *
 * Its reply is replaced by a plain one that keeps only the cookies, because the
 * original includes the session token, which page scripts must never see.
 */
export async function forwardToAuth(req: NextRequest, path: string, body: Record<string, unknown>): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json" });
  for (const name of ["cookie", "origin", "user-agent", "x-forwarded-for"]) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  const result = await getAuth().handler(
    new Request(`${appUrl().origin}/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) }),
  );
  const res = result.ok
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: errorMessage(result.status, path) }, { status: result.status });
  for (const cookie of result.headers.getSetCookie()) res.headers.append("Set-Cookie", cookie);
  return res;
}

function errorMessage(status: number, path: string): string {
  if (status === 429) return "Too many attempts. Please try again in 15 minutes.";
  if (path === "/sign-in/email") return "The email or password is not correct.";
  if (path === "/reset-password") return "This link is not valid any more. Ask for a new one.";
  return "That did not work. Please try again.";
}
