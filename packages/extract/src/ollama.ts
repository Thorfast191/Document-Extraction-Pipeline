import { ProviderError, type Provider } from "./provider.js";

/** A model on this machine. Free, and nothing leaves the computer. */
export const ollama: Provider = async (request) => {
  const host = process.env.OLLAMA_HOST ?? "http://localhost:11434";
  let response: Response;
  let payload: { message?: { content?: string }; prompt_eval_count?: number; eval_count?: number };
  try {
    response = await fetch(`${host}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(request.timeoutMs),
      body: JSON.stringify({
        model: request.model,
        messages: [
          { role: "system", content: request.systemPrompt },
          { role: "user", content: request.userPrompt, images: request.images },
        ],
        format: request.jsonSchema,
        stream: false,
        options: { temperature: 0 },
      }),
    });
    payload = (await response.json()) as typeof payload;
  } catch {
    throw new ProviderError("Ollama did not answer.", true);
  }
  // A 500 here means the model itself failed on this input, and at temperature 0 it fails the same way again.
  if (!response.ok) throw new ProviderError(`Ollama returned ${response.status}.`, [429, 503].includes(response.status));

  return {
    text: payload.message?.content ?? "",
    usage: { promptTokens: payload.prompt_eval_count ?? 0, completionTokens: payload.eval_count ?? 0 },
  };
};
