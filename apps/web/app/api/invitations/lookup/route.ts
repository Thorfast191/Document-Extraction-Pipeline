import { NextResponse } from "next/server";
import { z } from "zod";
import { clientIp, limit, publicRoute, readJson } from "../../../../lib/http";
import { lookUpInvitation } from "../../../../lib/team";

const Body = z.object({ token: z.string().min(1).max(200) });

export const POST = publicRoute(async (req) => {
  await limit(`invitation:${clientIp(req)}`, { limit: 30, windowSeconds: 900 });
  const { token } = await readJson(req, Body);
  return NextResponse.json(await lookUpInvitation(token));
});
