import { forwardToAuth } from "../../../../lib/auth-forward";
import { publicRoute } from "../../../../lib/http";

export const POST = publicRoute((req) => forwardToAuth(req, "/sign-out", {}));
