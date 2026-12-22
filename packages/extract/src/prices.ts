/**
 * The only place prices are written down. US dollars per million tokens.
 * Source: https://platform.claude.com/docs/en/about-claude/pricing
 * Check the page again before changing a model, and update the date.
 */
export const PRICES_CHECKED_ON = "2026-12-23";

interface Rate {
  input: number;
  output: number;
}
interface Price extends Rate {
  /** Some models charge more for the whole call once the prompt is longer than this. */
  long?: Rate & { overPromptTokens: number };
}

const PRICES: Record<string, Price> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, long: { overPromptTokens: 100_000, input: 0.5, output: 2.5 } },
  "claude-sonnet-5-6": { input: 2, output: 10 },
  "claude-opus-5-6": { input: 4, output: 20 },
};

export function hasPrice(model: string): boolean {
  return model in PRICES;
}

export function costUsd(model: string, usage: { promptTokens: number; completionTokens: number }): number {
  const price = PRICES[model];
  if (!price) throw new Error(`No price is recorded for the model "${model}".`);
  const rate = price.long && usage.promptTokens > price.long.overPromptTokens ? price.long : price;
  return (usage.promptTokens * rate.input + usage.completionTokens * rate.output) / 1_000_000;
}
