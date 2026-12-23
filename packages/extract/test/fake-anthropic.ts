import http from "node:http";
import type { AddressInfo } from "node:net";

export interface SeenRequest {
  model: string;
  system: string;
  messages: Array<{ content: Array<{ type: string; text?: string; source?: { media_type: string; data: string } }> }>;
  output_config: { format: { schema: { properties: Record<string, unknown> } } };
}

export interface FakeReply {
  status?: number;
  headers?: Record<string, string>;
  stopReason?: string;
  /** The model's answer: a value, or exact text. */
  json?: unknown;
  text?: string;
  delayMs?: number;
  input?: number;
  output?: number;
}

/** Stands in for Anthropic's API on this machine, so tests send nothing anywhere and cost nothing. */
export async function fakeAnthropic(answer: (request: SeenRequest, callNumber: number) => FakeReply) {
  const seen: SeenRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const request = JSON.parse(Buffer.concat(chunks).toString()) as SeenRequest;
      seen.push(request);
      const reply = answer(request, seen.length);
      const status = reply.status ?? 200;
      const send = (body: string) =>
        setTimeout(() => {
          res.writeHead(status, { "content-type": "application/json", ...reply.headers });
          res.end(body);
        }, reply.delayMs ?? 0);
      send(
        JSON.stringify(
          status >= 400
            ? { type: "error", error: { type: "api_error", message: "SECRET detail from the service" } }
            : {
                id: "msg_test",
                type: "message",
                role: "assistant",
                model: request.model,
                content: [{ type: "text", text: reply.text ?? JSON.stringify(reply.json) }],
                stop_reason: reply.stopReason ?? "end_turn",
                stop_sequence: null,
                usage: { input_tokens: reply.input ?? 1000, output_tokens: reply.output ?? 100 },
              },
        ),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    seen,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
