import { NextResponse, type NextRequest } from "next/server";
import type { z } from "zod";
import { consumeRateLimit, type RateLimitRule } from "@dep/db";
import { appUrl } from "./env";
import { logError } from "./log";
import { getSession, type SessionContext } from "./session";

/** An error whose message is safe and useful to show to the user. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details: Record<string, unknown> = {},
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type Params = Record<string, string>;
interface RouteContext<P> {
  params: Promise<P>;
}
type RouteHandler<P> = (req: NextRequest, ctx: RouteContext<P>) => Promise<Response>;

const PER_USER: RateLimitRule = { limit: 600, windowSeconds: 60 };
const ID = /^[a-z0-9-]{8,64}$/i;

/**
 * Wraps every route that touches company data. Rejects requests from other
 * websites, requires a valid session, and hands the handler a session whose
 * company was looked up on the server.
 */
export function authedRoute<P extends Params = Params>(
  handler: (input: { req: NextRequest; params: P; session: SessionContext }) => Promise<Response>,
  options: { role?: "OWNER"; operator?: true } = {},
): RouteHandler<P> {
  return (req, ctx) =>
    respond(req, async () => {
      assertSameOrigin(req);
      const session = await getSession(req.headers);
      if (!session) throw new ApiError(401, "Please sign in.");
      // As if the route did not exist.
      if (options.operator && !session.isOperator) throw notFound();
      if (options.role === "OWNER" && session.role !== "OWNER") {
        throw new ApiError(403, "Only an owner can do this.");
      }
      await limit(`user:${session.userId}`, PER_USER);
      const params = (await ctx.params) ?? ({} as P);
      if (Object.values(params).some((id) => !ID.test(id))) throw notFound();
      return handler({ req, params, session });
    });
}

/** For the few routes that must work without a login. Listed in app/api/attacks.test.ts. */
export function publicRoute(handler: (req: NextRequest) => Promise<Response>): RouteHandler<Params> {
  return (req) =>
    respond(req, async () => {
      assertSameOrigin(req);
      return handler(req);
    });
}

/** Same answer for "does not exist" and "belongs to another company". */
export function notFound(): ApiError {
  return new ApiError(404, "Not found.");
}

export async function limit(key: string, rule: RateLimitRule, message = "Too many requests. Please wait a moment."): Promise<void> {
  const { allowed, retryAfterSeconds } = await consumeRateLimit(key, rule);
  if (!allowed) throw new ApiError(429, message, {}, { "Retry-After": String(retryAfterSeconds) });
}

/** The visitor's address as set by our reverse proxy. Used only for rate limits. */
export function clientIp(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown";
}

const MAX_JSON_BYTES = 64 * 1024;

export async function readJson<T extends z.ZodType>(req: NextRequest, schema: T): Promise<z.output<T>> {
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    throw new ApiError(415, "Expected JSON.");
  }
  const text = await req.text();
  if (text.length > MAX_JSON_BYTES) throw new ApiError(413, "Request is too large.");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ApiError(400, "Invalid JSON.");
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? "Invalid request.");
  return parsed.data;
}

const SAFE_METHODS = new Set(["GET", "HEAD"]);

/** Blocks requests that another website makes the visitor's browser send. */
function assertSameOrigin(req: NextRequest): void {
  if (SAFE_METHODS.has(req.method)) return;
  if (req.headers.get("origin") !== appUrl().origin) throw new ApiError(403, "Request blocked.");
}

async function respond(req: NextRequest, fn: () => Promise<Response>): Promise<Response> {
  let res: Response;
  try {
    res = await fn();
  } catch (err) {
    if (err instanceof ApiError) {
      res = NextResponse.json({ error: err.message, ...err.details }, { status: err.status, headers: err.headers });
    } else {
      const reference = logError(`${req.method} route`, err);
      res = NextResponse.json({ error: "Something went wrong on our side.", reference }, { status: 500 });
    }
  }
  if (!res.headers.has("Cache-Control")) res.headers.set("Cache-Control", "no-store");
  if (!res.headers.has("Content-Security-Policy")) {
    res.headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  }
  return res;
}
