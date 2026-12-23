import { createHash } from "node:crypto";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { authDb, consumeRateLimit } from "@dep/db";
import { sendEmail } from "./email";
import { appUrl, authSecret } from "./env";

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

const HOUR = 60 * 60;
/** Attempts per email address, whatever IP they come from. Applies whether or not the address has an account. */
const PER_EMAIL = { limit: 10, windowSeconds: 15 * 60 };

function build() {
  const url = appUrl();
  return betterAuth({
    appName: "Invoice Inbox",
    baseURL: url.origin,
    basePath: "/api/auth",
    secret: authSecret(),
    trustedOrigins: [url.origin],
    database: prismaAdapter(authDb(), { provider: "postgresql", transaction: true }),
    telemetry: { enabled: false },
    // The library's own messages can include email addresses, so extra arguments are dropped.
    logger: {
      log: (level, message) => {
        if (level === "error") console.error(JSON.stringify({ level, where: "auth", message }));
      },
    },
    emailAndPassword: {
      enabled: true,
      // Accounts are created only by accepting an invitation (lib/team.ts).
      disableSignUp: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      resetPasswordTokenExpiresIn: HOUR / 2,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) => {
        // Not awaited: waiting for the mail server would make the reply slower
        // only for addresses that exist, and so reveal which ones do.
        void sendEmail({
          to: user.email,
          subject: "Reset your Invoice Inbox password",
          text:
            "Someone asked to reset the password for this email address.\n\n" +
            `Choose a new password (the link works for 30 minutes):\n${url.origin}/reset-password#${token}\n\n` +
            "If this was not you, ignore this email. Your password has not changed.",
        });
      },
    },
    verification: { storeIdentifier: "hashed" },
    session: { expiresIn: 24 * HOUR, updateAge: HOUR },
    advanced: {
      cookiePrefix: "invoice-inbox",
      useSecureCookies: url.protocol === "https:",
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", path: "/" },
      // Set by our own reverse proxy, which discards any value the visitor sent.
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 60,
      customRules: {
        "/sign-in/email": { window: 15 * 60, max: 30 },
        "/request-password-reset": { window: HOUR, max: 10 },
        "/reset-password": { window: HOUR, max: 20 },
      },
      customStorage: {
        consume: async (key, rule) => {
          const result = await consumeRateLimit(`auth:${key}`, { limit: rule.max, windowSeconds: rule.window });
          return { allowed: result.allowed, retryAfter: result.allowed ? null : result.retryAfterSeconds };
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-in/email" && ctx.path !== "/request-password-reset") return;
        const body: unknown = ctx.body;
        const email = body && typeof body === "object" && "email" in body ? String(body.email) : "";
        const hash = createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
        const { allowed } = await consumeRateLimit(`auth-email:${ctx.path}:${hash}`, PER_EMAIL);
        if (!allowed) {
          throw new APIError("TOO_MANY_REQUESTS", { message: "Too many attempts. Please try again in 15 minutes." });
        }
      }),
    },
  });
}

let instance: ReturnType<typeof build> | undefined;

export function getAuth(): ReturnType<typeof build> {
  return (instance ??= build());
}
