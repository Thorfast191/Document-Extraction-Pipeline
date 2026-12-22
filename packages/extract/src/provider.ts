/** What client.ts needs from an AI provider. One call, no retries. */
export interface ProviderRequest {
  model: string;
  systemPrompt: string;
  userPrompt: string;
  images: string[];
  jsonSchema: object;
  timeoutMs: number;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
}

export interface ProviderReply {
  text: string;
  usage: Usage | null;
}

export type Provider = (request: ProviderRequest) => Promise<ProviderReply>;

/** Messages must never include document text or the model's answer: they can end up in logs. */
export class ProviderError extends Error {
  constructor(
    message: string,
    /** True only when the same request could succeed later, such as when the service is busy. */
    readonly temporary: boolean,
    /** What the failed attempt was billed for, when the provider said so. */
    readonly usage: Usage | null = null,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
