import { z } from "zod";
import { forwardToAuth } from "../../../../lib/auth-forward";
import { publicRoute, readJson } from "../../../../lib/http";

const Body = z.object({ email: z.email("Enter a valid email address.").max(254).transform((v) => v.toLowerCase()) });

/** Always gives the same answer, whether or not the address has an account. */
export const POST = publicRoute(async (req) => forwardToAuth(req, "/request-password-reset", await readJson(req, Body)));
