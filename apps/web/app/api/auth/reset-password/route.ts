import { z } from "zod";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "../../../../lib/auth";
import { forwardToAuth } from "../../../../lib/auth-forward";
import { publicRoute, readJson } from "../../../../lib/http";

const Body = z.object({
  token: z.string().min(1).max(200),
  newPassword: z
    .string()
    .min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters.`)
    .max(MAX_PASSWORD_LENGTH, `Use at most ${MAX_PASSWORD_LENGTH} characters.`),
});

/** Also signs the user out everywhere (revokeSessionsOnPasswordReset). */
export const POST = publicRoute(async (req) => forwardToAuth(req, "/reset-password", await readJson(req, Body)));
