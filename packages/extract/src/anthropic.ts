import Anthropic from "@anthropic-ai/sdk";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { ProviderError, type Provider, type Usage } from "./provider.js";

const MAX_IMAGE_EDGE = 2000;
const MAX_OUTPUT_TOKENS = 16_000;
const MAX_RETRY_WAIT_MS = 30_000;

/** Claude, through the official SDK. Sends page images to Anthropic, so it is off unless LLM_PROVIDER says so. */
export const anthropic: Provider = async (request) => {
  // Retries are off because client.ts counts attempts and adds up what each one cost.
  // Logging is off because the SDK can log request bodies.
  const client = new Anthropic({ maxRetries: 0, timeout: request.timeoutMs, logLevel: "off" });
  const images = await Promise.all(request.images.map(shrink));

  let message: Anthropic.Message;
  try {
    message = await client.messages.create({
      model: request.model,
      max_tokens: MAX_OUTPUT_TOKENS,
      system: request.systemPrompt,
      output_config: {
        effort: "medium",
        format: { type: "json_schema", schema: request.jsonSchema as Record<string, unknown> },
      },
      messages: [
        {
          role: "user",
          content: [
            ...images.flatMap((data, i): Anthropic.ContentBlockParam[] => [
              { type: "text", text: `Page ${i + 1}:` },
              { type: "image", source: { type: "base64", media_type: "image/jpeg", data } },
            ]),
            { type: "text", text: request.userPrompt },
          ],
        },
      ],
    });
  } catch (err) {
    throw toProviderError(err);
  }

  const usage: Usage = { promptTokens: message.usage.input_tokens, completionTokens: message.usage.output_tokens };
  // The service can send reasons this SDK version has no type for.
  const stopReason: string | null = message.stop_reason;
  if (stopReason !== "end_turn") {
    // Anthropic's docs: this one can succeed when sent again. A refusal or a cut-off answer cannot.
    const temporary = stopReason === "schema_enforcement_failed";
    throw new ProviderError(`The model stopped early: ${stopReason}.`, temporary, usage);
  }
  const text = message.content.filter((block) => block.type === "text").at(-1)?.text ?? "";
  return { text, usage };
};

function toProviderError(err: unknown): ProviderError {
  if (err instanceof Anthropic.APIConnectionError) return new ProviderError("Anthropic did not answer.", true);
  if (err instanceof Anthropic.APIError) {
    const status = err.status ?? 0;
    const seconds = Number(err.headers?.get("retry-after"));
    const wait = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_RETRY_WAIT_MS) : null;
    return new ProviderError(`Anthropic returned ${status}.`, [408, 409, 429].includes(status) || status >= 500, null, wait);
  }
  return new ProviderError("The request to Anthropic could not be made. Check the sign-in or API key.", false);
}

/** Large scans and phone photos would hit the request size limit and cost more, without being easier to read. */
async function shrink(base64: string): Promise<string> {
  const image = await loadImage(Buffer.from(base64, "base64"));
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(image.width, image.height));
  const canvas = createCanvas(Math.round(image.width * scale), Math.round(image.height * scale));
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  return (await canvas.encode("jpeg", 90)).toString("base64");
}
