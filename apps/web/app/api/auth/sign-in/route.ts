import { z } from "zod";
import { MAX_PASSWORD_LENGTH } from "../../../../lib/auth";
import { forwardToAuth } from "../../../../lib/auth-forward";
import { publicRoute, readJson } from "../../../../lib/http";

const Body = z.object({
  email: z.string().max(254).transform((v) => v.trim().toLowerCase()),
  password: z.string().max(MAX_PASSWORD_LENGTH),
});

export const POST = publicRoute(async (req) => forwardToAuth(req, "/sign-in/email", await readJson(req, Body)));
