import { fork } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ParseInput, ParseOutcome } from "./types.js";

const CHILD = fileURLToPath(new URL("./isolated-child.ts", import.meta.url));

/**
 * Runs parseDocument in its own process. Uploaded files are untrusted: one that
 * hangs, crashes or eats memory can only take down that process, which is
 * killed after `timeoutMs`. It is started without our environment, so a
 * malicious file cannot reach the database password or the AI key either.
 */
export function parseDocumentIsolated(input: ParseInput, options: { timeoutMs: number }): Promise<ParseOutcome> {
  return new Promise((resolve) => {
    const loader = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
    const child = fork(CHILD, [], {
      execArgv: ["--import", loader, "--max-old-space-size=1024"],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: process.env.NODE_ENV },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });

    let settled = false;
    const finish = (outcome: ParseOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      resolve(outcome);
    };
    const timer = setTimeout(
      () => finish({ ok: false, kind: "TIMEOUT", reason: `Reading took longer than ${options.timeoutMs / 1000}s.` }),
      options.timeoutMs,
    );
    child.once("message", (outcome) => finish(outcome as ParseOutcome));
    child.once("error", () => finish({ ok: false, kind: "UNKNOWN", reason: "The reader could not be started." }));
    child.once("exit", () => finish({ ok: false, kind: "UNKNOWN", reason: "The reader stopped unexpectedly." }));
    child.send(input, () => undefined);
  });
}
