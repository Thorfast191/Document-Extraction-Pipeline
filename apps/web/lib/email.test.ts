import net, { type AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sendEmail } from "./email";

/** The smallest mail server that nodemailer will talk to. Keeps what it is given. */
async function mailServer() {
  const received: string[] = [];
  const server = net.createServer((socket) => {
    let inMessage = false;
    let message = "";
    socket.write("220 test\r\n");
    socket.on("data", (chunk) => {
      const text = chunk.toString();
      if (inMessage) {
        message += text;
        if (!message.endsWith("\r\n.\r\n")) return;
        received.push(message);
        inMessage = false;
        socket.write("250 ok\r\n");
      } else if (text.startsWith("DATA")) {
        inMessage = true;
        socket.write("354 go\r\n");
      } else {
        socket.write(text.startsWith("QUIT") ? "221 bye\r\n" : "250 ok\r\n");
      }
    });
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { received, port: (server.address() as AddressInfo).port, close: () => server.close() };
}

describe("sendEmail", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  const email = { to: "person@example.test", subject: "Hello", text: "Open http://localhost:3000/invite#abc" };

  it("sends the message", async () => {
    const server = await mailServer();
    vi.stubEnv("SMTP_URL", `smtp://127.0.0.1:${server.port}`);
    vi.stubEnv("EMAIL_FROM", "inbox@example.test");
    expect(await sendEmail(email)).toBe(true);
    server.close();
    expect(server.received).toHaveLength(1);
    expect(server.received[0]).toContain("To: person@example.test");
    expect(server.received[0]).toContain("/invite#abc");
  });

  it("says so when email is not set up, or the server cannot be reached", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubEnv("SMTP_URL", "");
    expect(await sendEmail(email)).toBe(false);
    vi.stubEnv("SMTP_URL", "smtp://127.0.0.1:9");
    vi.stubEnv("EMAIL_FROM", "inbox@example.test");
    expect(await sendEmail(email)).toBe(false);
    expect(JSON.stringify(logged.mock.calls)).not.toContain("person@example.test");
  });
});
