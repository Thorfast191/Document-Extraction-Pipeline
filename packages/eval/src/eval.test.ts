import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeAnthropic } from "../../extract/test/fake-anthropic.js";
import { makePdf } from "../../parse/test/make-pdf.js";
import { runEval, summarise } from "./index.js";
import { labelServer } from "./label-server.js";
import type { SampleFolders } from "./labels.js";
import { report } from "./report.js";

const HEAD = [
  "Acme Ltd",
  "Invoice A-1",
  "Date 2026-01-20",
  "Billed to Buyer Inc",
  "Desk 1 100.00 100.00",
  "Shipping 0.00",
  "Subtotal 100.00",
  "Tax 10.00",
  "Total 110.00",
];
const TRUTH = {
  vendor_name: "Acme Ltd",
  bill_to_name: "Buyer Inc",
  invoice_number: "A-1",
  invoice_date: "2026-01-20",
  subtotal: "100.00",
  tax_amount: "10.00",
  total_amount: "110.00",
};
const DESK = { description: "Desk", quantity: "1", unit_price: "100.00", amount: "100.00" };

let folders: SampleFolders;
let ai: Awaited<ReturnType<typeof fakeAnthropic>>;
let answer: Record<string, string>;

beforeAll(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "eval-test-"));
  folders = { fixtures: path.join(root, "fixtures"), privateSamples: path.join(root, "private") };
  await mkdir(path.join(folders.fixtures, "invoices"), { recursive: true });
  await mkdir(folders.privateSamples);
  await writeFile(path.join(folders.fixtures, "invoices/a.pdf"), makePdf([HEAD]));
  await writeFile(path.join(folders.fixtures, "invoices/b.pdf"), makePdf([HEAD]));
  await writeFile(path.join(folders.privateSamples, "secret-client.pdf"), makePdf([HEAD]));
  await writeFile(
    path.join(folders.fixtures, "labels.json"),
    JSON.stringify({ documents: [{ documentType: "receipt", file: "r.jpg", fields: { total_amount: null } }] }),
  );
  ai = await fakeAnthropic((request) => {
    const keys = Object.keys(request.output_config.format.schema.properties);
    return { json: keys.includes("items") ? { items: [DESK] } : Object.fromEntries(keys.map((k) => [k, answer[k] ?? ""])) };
  });
  vi.stubEnv("LLM_PROVIDER", "anthropic");
  vi.stubEnv("EXTRACT_MODEL", "claude-haiku-5-5");
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
  vi.stubEnv("ANTHROPIC_BASE_URL", ai.url);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await ai.close();
  await rm(path.dirname(folders.fixtures), { recursive: true, force: true });
});

describe("typing in the answers", () => {
  let base: string;
  const server = () => labelServer(folders);
  let running: ReturnType<typeof server>;
  beforeAll(async () => {
    running = server();
    await new Promise<void>((resolve) => running.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(running.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((resolve) => running.close(resolve)));

  const save = (n: number, file: string, origin = base) =>
    fetch(`${base}/save?n=${n}`, {
      method: "POST",
      headers: { Origin: origin },
      body: JSON.stringify({ file, fields: { ...TRUTH, due_date: "  ", made_up: "x" }, lineItems: [DESK, { amount: "" }] }),
    });

  it("saves answers, keeps the other entries, and drops what does not belong", async () => {
    expect((await save(0, "a.pdf")).status).toBe(200);
    expect((await save(2, "secret-client.pdf")).status).toBe(200);
    const saved = JSON.parse(await readFile(path.join(folders.fixtures, "labels.json"), "utf8")) as { documents: unknown[] };
    expect(saved.documents).toHaveLength(2);
    expect(saved.documents[0]).toMatchObject({ documentType: "receipt", file: "r.jpg" });
    expect(saved.documents[1]).toMatchObject({
      file: "a.pdf",
      done: true,
      fields: { ...TRUTH, due_date: null },
      lineItems: [DESK],
    });
    expect(JSON.stringify(saved)).not.toMatch(/made_up|secret-client/); // private names stay in the private folder
  });

  it("refuses other websites, and a list that changed meanwhile", async () => {
    expect((await save(0, "a.pdf", "https://evil.example")).status).toBe(403);
    expect((await save(1, "a.pdf")).status).toBe(409);
    expect((await fetch(`${base}/file?n=99`)).status).toBe(404);
  });
});

describe("runEval", () => {
  it("measures only labelled samples, and leaves private ones at home", async () => {
    answer = TRUTH;
    const run = await runEval(folders);
    expect(run).toMatchObject({ notLabelled: 1, notAllowed: 1, results: [{ file: "a.pdf", autoApproved: true, failure: null }] });
    const s = summarise(run.results);
    expect(s).toMatchObject({ invoices: 1, lines: { right: 1, counted: 1 }, autoApproved: 1, silentlyWrong: 0, silentlyWrongTotals: 0 });
    expect(s.perField.find((f) => f.key === "due_date")?.score.counted).toBe(0);
    expect(s.costUsd).toBeGreaterThan(0);
  });

  it("counts a wrong total that every check lets through as silently wrong", async () => {
    // All printed on the page, and 100 + 0 = 100.
    answer = { ...TRUTH, tax_amount: "0.00", total_amount: "100.00" };
    const s = summarise((await runEval(folders)).results);
    expect(s).toMatchObject({ autoApproved: 1, silentlyWrong: 1, silentlyWrongTotals: 1 });
    expect(s.perField.find((f) => f.key === "tax_amount")).toMatchObject({ wrong: 1 });
  });

  it("does not count a wrong total as silent when a check catches it", async () => {
    answer = { ...TRUTH, total_amount: "10.00" };
    const s = summarise((await runEval(folders)).results);
    expect(s).toMatchObject({ autoApproved: 0, silentlyWrongTotals: 0 });
    expect(s.perField.find((f) => f.key === "total_amount")?.score).toEqual({ right: 0, counted: 1 });
  });

  it("writes a report without private file names", async () => {
    answer = TRUTH;
    vi.stubEnv("HOSTED_AI_DOCUMENTS", "all");
    const run = await runEval(folders);
    expect(run.results).toHaveLength(2);
    const text = report(run, "2026-12-23");
    expect(text).toContain("| Total amount right | 100.0% (1 of 1) | 95% |");
    expect(text).not.toContain("secret-client");
  });
});
