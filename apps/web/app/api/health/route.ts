import { NextResponse } from "next/server";
import { databaseAnswers } from "@dep/db";
import { publicRoute } from "../../../lib/http";

const KEEP_MS = 5_000;
let last: { at: number; ok: Promise<boolean> } | undefined;

/** Says only whether the site works. Asks the database at most every 5 seconds, so it cannot be used to overload it. */
export const GET = publicRoute(async () => {
  if (!last || Date.now() - last.at > KEEP_MS) last = { at: Date.now(), ok: databaseAnswers() };
  const ok = await last.ok;
  return NextResponse.json({ ok }, { status: ok ? 200 : 503 });
});
