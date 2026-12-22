import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { aiSettings } from "@dep/extract";
import { aiLimits } from "../lib/ai-budget";

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../fixtures");

/**
 * Until the go-live gate passes (docs/LAUNCH-PLAN.md, Phase 6), only the sample
 * files in fixtures/ may be sent to a hosted model. Customer files need
 * HOSTED_AI_DOCUMENTS=all, which is the owner's decision to make.
 */
export function maySendToModel(bytes: Buffer): boolean {
  if (!aiSettings().hosted || process.env.HOSTED_AI_DOCUMENTS === "all") return true;
  return sampleHashes().has(sha256(bytes));
}

/** Refuses to start with a hosted model that has no price or no spending limits. */
export function checkAiConfig(): void {
  if (aiSettings().hosted) aiLimits();
}

let samples: Set<string> | undefined;
function sampleHashes(): Set<string> {
  return (samples ??= new Set(
    existsSync(FIXTURES)
      ? readdirSync(FIXTURES, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => sha256(readFileSync(path.join(entry.parentPath, entry.name))))
      : [],
  ));
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
