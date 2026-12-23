import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fakeAnthropic } from "../../../packages/extract/test/fake-anthropic";

const WEB = path.resolve(__dirname, "..");

const VALUES: Record<string, string> = {
  vendor_name: "Azure Interior",
  invoice_number: "INV/2023/03/0008",
  invoice_date: "03/20/2023",
  due_date: "04/04/2023",
  bill_to_name: "Wrong Name Ltd",
  subtotal: "262.90",
  tax_amount: "16.94",
  total_amount: "279.84",
};
const ITEMS = [
  { description: "[17589684] Beeswax XL", quantity: "1.00", unit_price: "42.00", amount: "42.00" },
  { description: "[FURN_7777] Office Chair", quantity: "1.00", unit_price: "70.00", amount: "70.00" },
];

/** A fake AI service and the real worker program. */
export async function startWorker(): Promise<{ stop: () => Promise<void> }> {
  if (!new URL(process.env.DATABASE_URL ?? "").pathname.includes("test")) throw new Error("Browser tests need the test database.");
  const ai = await fakeAnthropic((request) => {
    const fields = Object.keys(request.output_config.format.schema.properties);
    return { json: fields.includes("items") ? { items: ITEMS } : Object.fromEntries(fields.map((f) => [f, VALUES[f] ?? ""])) };
  });
  const worker: ChildProcess = spawn("npx", ["--no-install", "tsx", "scripts/worker.ts"], {
    cwd: WEB,
    stdio: "ignore",
    env: {
      ...process.env,
      LLM_PROVIDER: "anthropic",
      EXTRACT_MODEL: "claude-haiku-5-5",
      ANTHROPIC_BASE_URL: ai.url,
      ANTHROPIC_API_KEY: "test-key",
      AI_LIMIT_PER_BUSINESS_USD: "1000",
      AI_LIMIT_TOTAL_USD: "1000",
      HOSTED_AI_DOCUMENTS: "all",
    },
  });
  return {
    stop: async () => {
      const ended = new Promise((resolve) => worker.once("exit", resolve));
      worker.kill("SIGTERM");
      await ended;
      await ai.close();
    },
  };
}
