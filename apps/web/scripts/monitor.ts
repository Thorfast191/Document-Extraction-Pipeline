import { existsSync } from "node:fs";
import { readFile, rename, stat, statfs, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { disconnectAll } from "@dep/db";
import { aiSpending, queueHealth } from "@dep/db/worker";
import { aiSettings } from "@dep/extract";
import { storageRoot } from "@dep/storage";
import { aiLimits, currentMonth } from "../lib/ai-budget";
import { sendEmail } from "../lib/email";
import { logInfo } from "../lib/log";

const EVERY_MS = 5 * 60_000;
const REMIND_AFTER_MS = 24 * 3_600_000;
const STUCK_AFTER_SECONDS = 15 * 60;
const BACKUP_MAX_AGE_HOURS = 26;
const FREE_SPACE_MIN = 0.1;
const SPENDING_WARNING = 0.8;
const ERROR_LOG_MAX_BYTES = 5_000_000;

export interface Problem {
  key: string;
  text: string;
}

interface State {
  /** Problems the owner was last told about. */
  told: string[];
  toldAt: number;
}

const statusFile = (name: string) => path.join(process.env.STATUS_DIR ?? "", name);

/** Everything that is wrong right now. A check that cannot run counts as a problem too. */
export async function findProblems(): Promise<Problem[]> {
  const checks: Record<string, () => Promise<string | null>> = {
    website: async () => {
      const res = await fetch(process.env.HEALTH_URL ?? "", { signal: AbortSignal.timeout(10_000) });
      return res.ok ? null : "The website or its database does not work.";
    },
    queue: async () => {
      const { waiting, oldestWaitSeconds } = await queueHealth();
      if (oldestWaitSeconds < STUCK_AFTER_SECONDS) return null;
      return `Invoices are not being read. ${waiting} waiting, the oldest for ${Math.round(oldestWaitSeconds / 60)} minutes. Is the worker running?`;
    },
    disk: async () => {
      const { bavail, blocks } = await statfs(storageRoot());
      const free = bavail / blocks;
      return free >= FREE_SPACE_MIN ? null : `The disk is almost full: ${Math.round(free * 100)}% free.`;
    },
    backup: async () => {
      const file = statusFile("backup.json");
      if (!existsSync(file)) return "There has been no backup yet.";
      const { finishedAt } = JSON.parse(await readFile(file, "utf8")) as { finishedAt: string };
      const hours = (Date.now() - Date.parse(finishedAt)) / 3_600_000;
      return hours <= BACKUP_MAX_AGE_HOURS ? null : `The last good backup is ${Math.round(hours)} hours old.`;
    },
    spending: async () => {
      if (!aiSettings().hosted) return null;
      const [{ totalUsd }, { total }] = [await aiSpending("", currentMonth()), aiLimits()];
      if (totalUsd < total * SPENDING_WARNING) return null;
      const stopped = totalUsd >= total ? " Reading has stopped for every company." : "";
      return `AI spending this month is $${totalUsd.toFixed(2)} of the $${total.toFixed(2)} limit.${stopped}`;
    },
    errors: async () => {
      const count = await recentErrors();
      return count === 0 ? null : `${count} ${count === 1 ? "error" : "errors"} in the log in the last hour.`;
    },
  };
  const found = await Promise.all(
    Object.entries(checks).map(async ([key, check]) => {
      const text = await check().catch(() => (key === "website" ? "The website does not answer." : `The check "${key}" could not run.`));
      return text ? [{ key, text }] : [];
    }),
  );
  return found.flat();
}

/** Counts what the website and the worker wrote with `logError`. */
async function recentErrors(): Promise<number> {
  const file = statusFile("errors.log");
  if (!existsSync(file)) return 0;
  const from = new Date(Date.now() - 3_600_000).toISOString();
  const count = (await readFile(file, "utf8")).split("\n").filter((line) => (/"at":"([^"]+)"/.exec(line)?.[1] ?? "") > from).length;
  if ((await stat(file)).size > ERROR_LOG_MAX_BYTES) await rename(file, `${file}.old`);
  return count;
}

/** For the admin page, which cannot run these checks itself. Renamed into place, so it never reads half a file. */
export async function publish(problems: Problem[]): Promise<void> {
  const file = statusFile("problems.json");
  await writeFile(`${file}.new`, JSON.stringify({ at: new Date(), problems }));
  await rename(`${file}.new`, file);
}

/** Writes to the owner when something changes, and once a day while it stays broken. Returns the email, if any. */
export async function tellOwner(problems: Problem[], now = Date.now()): Promise<{ subject: string; text: string } | null> {
  const file = statusFile("monitor.json");
  const before: State = existsSync(file) ? (JSON.parse(await readFile(file, "utf8")) as State) : { told: [], toldAt: 0 };
  const keys = problems.map((p) => p.key).sort();
  const isNew = keys.some((key) => !before.told.includes(key));
  const solved = keys.length === 0 && before.told.length > 0;
  const remind = keys.length > 0 && now - before.toldAt > REMIND_AFTER_MS;
  if (!isNew && !solved && !remind) return null;

  const place = process.env.INBOX_ENV ?? "unknown";
  const email = solved
    ? { subject: `Invoice Inbox (${place}): working again`, text: "All checks pass again." }
    : {
        subject: `Invoice Inbox (${place}): ${problems.length === 1 ? "1 problem" : `${problems.length} problems`}`,
        text: `${problems.map((p) => `- ${p.text}`).join("\n")}\n\nWhat to do: docs/INCIDENT.md`,
      };
  const sent = await sendEmail({ to: process.env.ALERT_EMAIL ?? "", ...email });
  logInfo("monitor.alert", { problems: keys.join(","), emailed: sent });
  // Not remembered when the email failed, so the next round tries again.
  if (sent) await writeFile(file, JSON.stringify({ told: keys, toldAt: now } satisfies State));
  return email;
}

async function main(): Promise<void> {
  if (!process.env.STATUS_DIR || !process.env.HEALTH_URL) {
    console.error("Refusing to start: STATUS_DIR and HEALTH_URL must be set.");
    process.exitCode = 1;
    return;
  }
  if (process.argv.includes("--test-email")) {
    const sent = await sendEmail({ to: process.env.ALERT_EMAIL ?? "", subject: "Invoice Inbox: test", text: "Alerts reach you." });
    console.log(sent ? "Sent. Check the inbox of ALERT_EMAIL." : "Not sent. Check SMTP_URL, EMAIL_FROM and ALERT_EMAIL.");
    process.exitCode = sent ? 0 : 1;
    return;
  }
  const once = process.argv.includes("--once");
  let stopping = false;
  let wake = () => {};
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => ((stopping = true), wake()));
  while (!stopping) {
    const problems = await findProblems();
    if (once) {
      console.log(problems.length === 0 ? "No problems." : problems.map((p) => `- ${p.text}`).join("\n"));
      break;
    }
    await publish(problems).catch(() => logInfo("monitor.publish-failed"));
    await tellOwner(problems).catch(() => logInfo("monitor.failed"));
    // A service outside this server warns when these stop: nothing here can report that the server itself is gone.
    if (process.env.HEARTBEAT_URL && !problems.some((p) => p.key === "website")) {
      await fetch(process.env.HEARTBEAT_URL, { signal: AbortSignal.timeout(10_000) }).catch(() => logInfo("monitor.heartbeat-failed"));
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, EVERY_MS);
      wake = () => (clearTimeout(timer), resolve());
    });
  }
  await disconnectAll();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) void main();
