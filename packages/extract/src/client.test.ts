import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import type { ParsedDocument } from "@dep/parse";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAnthropic, type FakeReply, type SeenRequest } from "../test/fake-anthropic.js";
import { aiSettings, callLlm, extractFieldGroup, extractLineItems, LlmCallError } from "./index.js";

const schema = { type: "object", additionalProperties: false, properties: { a: { type: "string" } }, required: ["a"] };
const ask = { systemPrompt: "system", userPrompt: "user", jsonSchema: schema };

let close: (() => Promise<void>) | undefined;
async function answerWith(answer: (request: SeenRequest, n: number) => FakeReply, model = "claude-sonnet-5-6") {
  const server = await fakeAnthropic(answer);
  close = server.close;
  vi.stubEnv("ANTHROPIC_BASE_URL", server.url);
  vi.stubEnv("LLM_PROVIDER", "anthropic");
  vi.stubEnv("EXTRACT_MODEL", model);
  return server;
}
const failure = async (call: Promise<unknown>): Promise<LlmCallError> => {
  const err = await call.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof LlmCallError)) throw new Error("expected the call to fail");
  return err;
};

beforeEach(() => void vi.spyOn(console, "log").mockImplementation(() => undefined));
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await close?.();
  close = undefined;
});

describe("choosing a model", () => {
  it("stays on this machine unless told otherwise", () => {
    vi.stubEnv("LLM_PROVIDER", "");
    vi.stubEnv("EXTRACT_MODEL", "");
    expect(aiSettings()).toMatchObject({ provider: "ollama", model: "llava", hosted: false });
  });

  it("refuses an unknown provider, and a hosted model without a price", () => {
    vi.stubEnv("LLM_PROVIDER", "somewhere-else");
    expect(() => aiSettings()).toThrow(/LLM_PROVIDER/);
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    vi.stubEnv("EXTRACT_MODEL", "claude-made-up");
    expect(() => aiSettings()).toThrow(/prices/);
  });
});

describe("cost", () => {
  it.each([
    ["claude-sonnet-5-6", 10_000, 500, 0.025],
    ["claude-haiku-5-5", 100_000, 1_000, 0.0105],
    ["claude-haiku-5-5", 100_001, 1_000, 0.0525005], // the higher rate for long prompts
  ])("%s: %i tokens in, %i out", async (model, input, output, expected) => {
    await answerWith(() => ({ json: { a: "x" }, input, output }), model);
    const result = await callLlm(ask);
    expect(result.costUsd).toBeCloseTo(expected, 9);
    expect(result).toMatchObject({ json: { a: "x" }, model, promptTokens: input, completionTokens: output, attempts: 1 });
  });
});

describe("retries", () => {
  it.each([429, 500, 529])("tries again after %i", async (status) => {
    const server = await answerWith((_, n) => (n === 1 ? { status, headers: { "retry-after": "0.01" } } : { json: { a: "x" } }));
    expect((await callLlm(ask)).attempts).toBe(2);
    expect(server.seen).toHaveLength(2);
  });

  it.each([400, 401, 402, 403, 404, 413])("does not repeat a request that failed with %i", async (status) => {
    const server = await answerWith(() => ({ status }));
    expect(await failure(callLlm(ask))).toMatchObject({ temporary: false, attempts: 1, costUsd: 0 });
    expect(server.seen).toHaveLength(1);
  });

  it("gives up after the last attempt and says that later could work", async () => {
    const server = await answerWith(() => ({ status: 529, headers: { "retry-after": "0.01" } }));
    expect(await failure(callLlm(ask))).toMatchObject({ temporary: true, attempts: 3 });
    expect(server.seen).toHaveLength(3);
  });

  it("counts the cost of attempts that were billed but useless", async () => {
    await answerWith((_, n) => (n === 1 ? { stopReason: "schema_enforcement_failed", text: "" } : { json: { a: "x" } }));
    expect((await callLlm(ask)).costUsd).toBeCloseTo(2 * 0.003, 9);
  });

  it.each(["refusal", "max_tokens"])("does not repeat after %s, but counts what it cost", async (stopReason) => {
    const server = await answerWith(() => ({ stopReason, text: '{"a":' }));
    const err = await failure(callLlm(ask));
    expect(err).toMatchObject({ temporary: false, attempts: 1 });
    expect(err.costUsd).toBeCloseTo(0.003, 9);
    expect(server.seen).toHaveLength(1);
  });

  it("stops waiting after the time limit", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    vi.stubEnv("EXTRACT_MODEL", "claude-sonnet-5-6");
    vi.stubEnv("ANTHROPIC_BASE_URL", "http://127.0.0.1:9");
    expect(await failure(callLlm({ ...ask, maxRetries: 0, timeoutMs: 200 }))).toMatchObject({ temporary: true });
  });

  it("never puts the document or the answer in an error, because errors are logged", async () => {
    await answerWith((_, n) => (n === 1 ? { text: "SECRET not json" } : { status: 400 }));
    for (const err of [await failure(callLlm(ask)), await failure(callLlm(ask))]) {
      expect(`${err.message}${err.stack}${JSON.stringify(err)}${String(err.cause)}`).not.toContain("SECRET");
    }
  });
});

describe("pages", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "pages-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const box = { x: 0, y: 0, width: 1, height: 1 };
  async function twoPages(width = 60, height = 80): Promise<ParsedDocument> {
    const pages = [];
    for (const pageNumber of [1, 2]) {
      const imageUri = path.join(dir, `${pageNumber}.png`);
      await writeFile(imageUri, createCanvas(width, height).toBuffer("image/png"));
      pages.push({ pageNumber, width, height, imageUri });
    }
    const block = (pageNumber: number, text: string) => ({ id: text, pageNumber, text, bbox: box, kind: "TEXT" });
    return { pages, blocks: [block(1, "Acme Ltd"), block(2, "Due 2026-01-31")] } as unknown as ParsedDocument;
  }
  const fields = [
    { key: "vendor", label: "Vendor", type: "STRING" },
    { key: "due", label: "Due date", type: "DATE" },
  ];

  it("sends every page in one call to a hosted model, made smaller first", async () => {
    const server = await answerWith(() => ({ json: { vendor: "Acme Ltd", due: "2026-01-31" } }));
    const values = await extractFieldGroup({ parsed: await twoPages(3000, 4000), fields, documentTypeLabel: "Invoice" });
    expect(values.map((v) => [v.value, v.pageNumber])).toEqual([
      ["Acme Ltd", 1],
      ["2026-01-31", 2],
    ]);
    expect(server.seen).toHaveLength(1);
    const images = server.seen[0]?.messages[0]?.content.filter((c) => c.type === "image") ?? [];
    expect(images).toHaveLength(2);
    const image = await loadImage(Buffer.from(images[0]?.source?.data ?? "", "base64"));
    expect([image.width, image.height]).toEqual([1500, 2000]);
  });

  it("shows a local model one page at a time, and asks later pages only for what is missing", async () => {
    const asked: Array<{ images: number; fields: string[] }> = [];
    vi.stubEnv("LLM_PROVIDER", "ollama");
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { format: { properties: object }; messages: Array<{ images?: string[] }> };
      asked.push({ images: body.messages[1]?.images?.length ?? 0, fields: Object.keys(body.format.properties) });
      const answer = asked.length === 1 ? { vendor: "Acme Ltd", due: "" } : { due: "2026-01-31" };
      return Promise.resolve(Response.json({ message: { content: JSON.stringify(answer) } }));
    });
    const values = await extractFieldGroup({ parsed: await twoPages(), fields, documentTypeLabel: "Invoice" });
    vi.unstubAllGlobals();
    expect(asked).toEqual([
      { images: 1, fields: ["vendor", "due"] },
      { images: 1, fields: ["due"] },
    ]);
    expect(values.map((v) => v.value)).toEqual(["Acme Ltd", "2026-01-31"]);
  });

  it("collects line items from every page", async () => {
    vi.stubEnv("LLM_PROVIDER", "ollama");
    let page = 0;
    vi.stubGlobal("fetch", () => {
      page++;
      return Promise.resolve(Response.json({ message: { content: JSON.stringify({ items: [{ vendor: `row ${page}` }] }) } }));
    });
    const rows = await extractLineItems({ parsed: await twoPages(), fields: fields.slice(0, 1), documentTypeLabel: "Invoice" });
    vi.unstubAllGlobals();
    expect(rows.map((r) => [r.rowIndex, r.values[0]?.value])).toEqual([
      [0, "row 1"],
      [1, "row 2"],
    ]);
  });
});
