import { z } from "zod";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "../../../../lib/auth";
import { forwardToAuth } from "../../../../lib/auth-forward";
import { clientIp, limit, publicRoute, readJson } from "../../../../lib/http";
import { acceptInvitation } from "../../../../lib/team";

const Body = z.object({
  token: z.string().min(1).max(200),
  name: z.string().trim().min(1, "Enter your name.").max(100),
  password: z
    .string()
    .min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters.`)
    .max(MAX_PASSWORD_LENGTH, `Use at most ${MAX_PASSWORD_LENGTH} characters.`),
});

/** Creates the account, then signs the new user in. */
export const POST = publicRoute(async (req) => {
  await limit(`invitation:${clientIp(req)}`, { limit: 30, windowSeconds: 900 });
  const body = await readJson(req, Body);
  const { email } = await acceptInvitation(body);
  return forwardToAuth(req, "/sign-in/email", { email, password: body.password });
});
