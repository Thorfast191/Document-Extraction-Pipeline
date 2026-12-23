import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { INVOICE_FIELDS } from "@dep/schema";
import { loadSamples, saveLabel, type SampleFolders } from "./labels.js";

const TYPES: Record<string, string> = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };
const MAX_BODY = 1_000_000;

/**
 * A page on this computer for typing in the correct answers. It shows the
 * invoice and empty boxes, and never what a model read: seeing a suggestion
 * makes people agree with it.
 */
export function labelServer(folders?: SampleFolders): Server {
  return createServer((req, res) => {
    handle(req, res, folders).catch((err: unknown) => {
      console.error(err);
      send(res, 500, { error: "Something went wrong. Look at the terminal." });
    });
  });
}

async function handle(req: IncomingMessage, res: ServerResponse, folders?: SampleFolders): Promise<void> {
  // Stops other websites from reaching this page through the browser.
  const host = req.headers.host ?? "";
  const ours = /^(localhost|127\.0\.0\.1):\d+$/.test(host);
  if (!ours || (req.method === "POST" && req.headers.origin !== `http://${host}`)) return send(res, 403, { error: "Not allowed." });

  const url = new URL(req.url ?? "/", `http://${host}`);
  if (req.method === "GET" && url.pathname === "/") {
    const page = await readFile(new URL("./label.html", import.meta.url));
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(page);
    return;
  }
  const samples = await loadSamples(folders);
  if (req.method === "GET" && url.pathname === "/samples") {
    return send(res, 200, {
      fields: INVOICE_FIELDS.map(({ key, label, type, isLineItem }) => ({ key, label, type, isLineItem: isLineItem ?? false })),
      samples: samples.map(({ label }) => ({ file: label.file, fields: label.fields, lineItems: label.lineItems, done: label.done })),
    });
  }
  const sample = samples[Number(url.searchParams.get("n") ?? "x")];
  if (!sample) return send(res, 404, { error: "Not found." });
  if (req.method === "GET" && url.pathname === "/file") {
    const type = TYPES[path.extname(sample.path).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "X-Content-Type-Options": "nosniff" }).end(await readFile(sample.path));
    return;
  }
  if (req.method === "POST" && url.pathname === "/save") {
    const body = JSON.parse(await readBody(req)) as { file?: unknown; fields?: unknown; lineItems?: unknown };
    // The list may have changed since the page was opened, for example when a file was added.
    if (body.file !== sample.label.file) return send(res, 409, { error: "The list of files changed. Reload the page." });
    const keys = (isLineItem: boolean) => INVOICE_FIELDS.filter((f) => (f.isLineItem ?? false) === isLineItem).map((f) => f.key);
    sample.label.fields = pick(body.fields, keys(false));
    sample.label.lineItems = (Array.isArray(body.lineItems) ? body.lineItems : [])
      .map((row) => pick(row, keys(true)))
      .filter((row) => Object.values(row).some((v) => v !== null));
    sample.label.done = true;
    await saveLabel(sample, folders);
    return send(res, 200, { ok: true });
  }
  send(res, 404, { error: "Not found." });
}

function pick(from: unknown, keys: string[]): Record<string, string | null> {
  const values = (typeof from === "object" && from !== null ? from : {}) as Record<string, unknown>;
  return Object.fromEntries(keys.map((key) => [key, (typeof values[key] === "string" && values[key].trim()) || null]));
}

async function readBody(req: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of req) {
    body += String(chunk);
    if (body.length > MAX_BODY) throw new Error("The answers are too long.");
  }
  return body;
}

function send(res: ServerResponse, status: number, body: object): void {
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
}
