import { anthropic } from "./anthropic.js";
import { ollama } from "./ollama.js";
import { costUsd, hasPrice } from "./prices.js";
import { ProviderError, type Provider, type ProviderReply } from "./provider.js";

/**
 * Every LLM call in this codebase goes through this file: retries, timeouts,
 * structured output and cost live here, per CLAUDE.md. Never call a provider
 * from anywhere else.
 */

const DEFAULT_MAX_RETRIES = 2;

export interface AiSettings {
  provider: "ollama" | "anthropic";
  model: string;
  /** True when page images leave this machine. */
  hosted: boolean;
  /** Small local models get confused by several pages at once, so they see one at a time. */
  imagesPerCall: number;
}

const PROVIDERS: Record<AiSettings["provider"], { call: Provider; hosted: boolean; imagesPerCall: number; timeoutMs: number }> = {
  ollama: { call: ollama, hosted: false, imagesPerCall: 1, timeoutMs: 60_000 },
  anthropic: { call: anthropic, hosted: true, imagesPerCall: 20, timeoutMs: 120_000 },
};

/**
 * Reads LLM_PROVIDER and EXTRACT_MODEL. A hosted model has to be named, and has
 * to have a recorded price: without one, spending limits could not work.
 */
export function aiSettings(): AiSettings {
  const provider = process.env.LLM_PROVIDER || "ollama";
  if (provider !== "ollama" && provider !== "anthropic") throw new Error("LLM_PROVIDER must be ollama or anthropic.");
  const { hosted, imagesPerCall } = PROVIDERS[provider];
  const model = process.env.EXTRACT_MODEL || (hosted ? "" : "llava");
  if (hosted && !hasPrice(model)) {
    throw new Error("EXTRACT_MODEL must be a model listed in packages/extract/src/prices.ts.");
  }
  return { provider, model, hosted, imagesPerCall };
}

export interface LlmCallOptions {
  model?: string;
  systemPrompt: string;
  userPrompt: string;
  /** Base64-encoded PNG/JPEG page images, no data: URI prefix. */
  images?: string[];
  /** JSON schema the response must conform to. Every object needs `additionalProperties: false`. */
  jsonSchema: object;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface LlmCallResult {
  json: unknown;
  raw: string;
  model: string;
  durationMs: number;
  promptTokens: number | null;
  completionTokens: number | null;
  /** Includes failed attempts that were billed. Always 0 for a local model. */
  costUsd: number;
  attempts: number;
}

export class LlmCallError extends Error {
  constructor(
    message: string,
    public readonly attempts: number,
    /** True when trying the document again later could work. */
    public readonly temporary: boolean,
    /** What the failed attempts cost. It still counts towards the spending limits. */
    public readonly costUsd: number,
  ) {
    super(message);
    this.name = "LlmCallError";
  }
}

export async function callLlm(options: LlmCallOptions): Promise<LlmCallResult> {
  const settings = aiSettings();
  const provider = PROVIDERS[settings.provider];
  const model = options.model ?? settings.model;
  if (settings.hosted && !hasPrice(model)) throw new LlmCallError("This model has no recorded price.", 0, false, 0);
  const maxAttempts = (options.maxRetries ?? DEFAULT_MAX_RETRIES) + 1;
  const price = (usage: ProviderReply["usage"]) => (settings.hosted && usage ? costUsd(model, usage) : 0);

  let spent = 0;
  for (let attempt = 1; ; attempt++) {
    const start = Date.now();
    try {
      const reply = await provider.call({
        model,
        systemPrompt: options.systemPrompt,
        userPrompt: options.userPrompt,
        images: options.images ?? [],
        jsonSchema: options.jsonSchema,
        timeoutMs: options.timeoutMs ?? provider.timeoutMs,
      });
      const result: LlmCallResult = {
        json: parseJson(reply),
        raw: reply.text,
        model,
        durationMs: Date.now() - start,
        promptTokens: reply.usage?.promptTokens ?? null,
        completionTokens: reply.usage?.completionTokens ?? null,
        costUsd: spent + price(reply.usage),
        attempts: attempt,
      };
      logCall(result);
      return result;
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      spent += price(err.usage);
      if (!err.temporary || attempt >= maxAttempts) throw new LlmCallError(err.message, attempt, err.temporary, spent);
      await sleep(err.retryAfterMs ?? 500 * 2 ** attempt);
    }
  }
}

function parseJson(reply: ProviderReply): unknown {
  try {
    return JSON.parse(reply.text);
  } catch {
    throw new ProviderError("The model's answer was not valid JSON.", false, reply.usage);
  }
}

function logCall(result: LlmCallResult): void {
  console.log(
    `[llm] model=${result.model} attempts=${result.attempts} durationMs=${result.durationMs} ` +
      `promptTokens=${result.promptTokens ?? "?"} completionTokens=${result.completionTokens ?? "?"} costUsd=${result.costUsd.toFixed(6)}`,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
