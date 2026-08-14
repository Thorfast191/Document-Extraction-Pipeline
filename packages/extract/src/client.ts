/**
 * Every LLM call in this codebase goes through this file — retries,
 * timeouts, structured output, and cost logging live here, per CLAUDE.md.
 * Never call the provider SDK/HTTP API directly from anywhere else.
 *
 * Provider: local Ollama (http://localhost:11434), explicitly approved for
 * this prototype in place of a paid API — see docs/PLAN.md. Cost is always
 * $0 since inference is local; token/duration logging is still recorded
 * for parity with the eventual hosted-provider path.
 */

const OLLAMA_HOST = process.env.OLLAMA_HOST ?? "http://localhost:11434";
const DEFAULT_MODEL = process.env.EXTRACT_MODEL ?? "llava";
// llama3.2-vision was tried first but this Ollama build (0.32.6, the winget-
// distributed latest as of 2026-08) fails to load it: "unknown model
// architecture: 'mllama'". llava is the fallback and is what's actually
// installed — see docs/PLAN.md Gate 4 notes.
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 2;

export interface LlmCallOptions {
  model?: string;
  systemPrompt: string;
  userPrompt: string;
  /** Base64-encoded PNG/JPEG page images, no data: URI prefix. */
  images?: string[];
  /** JSON schema the response must conform to (Ollama structured outputs). */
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
  /** Always 0 for local inference; kept for parity with a future hosted provider. */
  costUsd: number;
  attempts: number;
}

export class LlmCallError extends Error {
  constructor(
    message: string,
    public readonly attempts: number,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = "LlmCallError";
  }
}

export async function callLlm(options: LlmCallOptions): Promise<LlmCallResult> {
  const model = options.model ?? DEFAULT_MODEL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(`${OLLAMA_HOST}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: options.systemPrompt },
            {
              role: "user",
              content: options.userPrompt,
              images: options.images,
            },
          ],
          format: options.jsonSchema,
          stream: false,
          options: { temperature: 0 },
        }),
      });

      if (!response.ok) {
        const body = await response.text();
        throw new Error(`Ollama returned ${response.status}: ${body}`);
      }

      const payload = (await response.json()) as {
        message?: { content?: string };
        prompt_eval_count?: number;
        eval_count?: number;
      };

      const raw = payload.message?.content ?? "";
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch (parseErr) {
        throw new Error(`Model response was not valid JSON: ${raw.slice(0, 500)}`);
      }

      const durationMs = Date.now() - start;
      const result: LlmCallResult = {
        json,
        raw,
        model,
        durationMs,
        promptTokens: payload.prompt_eval_count ?? null,
        completionTokens: payload.eval_count ?? null,
        costUsd: 0,
        attempts: attempt,
      };
      logCall(result);
      return result;
    } catch (err) {
      lastError = err;
      if (attempt <= maxRetries) {
        await sleep(200 * attempt);
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  throw new LlmCallError(
    `LLM call failed after ${maxRetries + 1} attempt(s): ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    maxRetries + 1,
    lastError,
  );
}

function logCall(result: LlmCallResult): void {
  console.log(
    `[llm] model=${result.model} attempts=${result.attempts} durationMs=${result.durationMs} ` +
      `promptTokens=${result.promptTokens ?? "?"} completionTokens=${result.completionTokens ?? "?"} costUsd=${result.costUsd}`,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
