import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adminPrisma } from "@dep/db/admin";
import { claimDocument, type Claim } from "@dep/db/worker";
import { fakeAnthropic, type FakeReply } from "../../../packages/extract/test/fake-anthropic";
import { makePdf } from "../../../packages/parse/test/make-pdf";
import { deleteDocument } from "../lib/documents";
import { claimFor, closeAll, filesOf, makeCompany, removeCompany, uploadFor, type Company } from "../test/harness";
import { processClaim } from "./worker";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PDF = makePdf([["Acme Ltd", "Total 110.00"]]);
/** Older than anything other tests upload, so the queue hands these out first. */
const FIRST = new Date("1990-01-01T00:00:00Z");

describe("worker", () => {
  let company: Company;
  let server: Awaited<ReturnType<typeof fakeAnthropic>>;
  let answer: () => FakeReply;
  const programs: ChildProcess[] = [];

  beforeAll(async () => {
    company = await makeCompany("Worker Test");
    server = await fakeAnthropic((request) => {
      const asked = Object.keys(request.output_config.format.schema.properties);
      const good = asked.includes("items") ? { items: [] } : Object.fromEntries(asked.map((k) => [k, k === "total_amount" ? "110.00" : ""]));
      return { json: good, ...answer() };
    });
  });
  beforeEach(() => {
    answer = () => ({});
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubEnv("ANTHROPIC_BASE_URL", server.url);
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    vi.stubEnv("EXTRACT_MODEL", "claude-haiku-5-5");
    vi.stubEnv("AI_LIMIT_PER_BUSINESS_USD", "1000");
    vi.stubEnv("AI_LIMIT_TOTAL_USD", "1000000");
    vi.stubEnv("HOSTED_AI_DOCUMENTS", "all");
  });
  afterEach(() => {
    for (const program of programs.splice(0)) program.kill("SIGKILL");
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await server.close();
    await removeCompany(company.tenantId);
    await closeAll();
  });

  const upload = (uploadedAt?: Date) => uploadFor(company.tenantId, PDF, uploadedAt);
  const load = (id: string) => adminPrisma.document.findUniqueOrThrow({ where: { id }, include: { extractions: true } });
  const park = (ids: string[]) => adminPrisma.document.updateMany({ where: { id: { in: ids } }, data: { status: "APPROVED" } });

  describe("the queue", () => {
    it("never gives one document to two workers", async () => {
      const ids = await Promise.all(Array.from({ length: 6 }, () => upload(FIRST)));
      const claims = await Promise.all(Array.from({ length: 6 }, () => claimDocument(60)));
      expect(claims.map((c) => c?.id).sort()).toEqual([...ids].sort());
      expect(new Set(claims.map((c) => c?.token)).size).toBe(6);
      await park(ids);
    });

    it("hands out a document again once its worker's claim ran out, and not before", async () => {
      const id = await upload(FIRST);
      await adminPrisma.document.update({
        where: { id },
        data: { status: "EXTRACTING", claimToken: "crashed", claimedUntil: new Date(Date.now() + 1_500), attempts: 1 },
      });
      const early = await claimDocument(60);
      expect(early?.id).not.toBe(id);
      if (early) await adminPrisma.document.update({ where: { id: early.id }, data: { claimToken: null, claimedUntil: null, attempts: 0 } });
      await new Promise((resolve) => setTimeout(resolve, 1_700));
      expect(await claimDocument(60)).toMatchObject({ id, attempts: 2 });
      await park([id]);
    });
  });

  describe("when something goes wrong", () => {
    it("tries a busy model again later, and gives up after three tries", async () => {
      answer = () => ({ status: 529, headers: { "retry-after": "0.01" } });
      const id = await upload();
      expect(await processClaim(await claimFor(id, 1))).toBe("retry");
      const waiting = await load(id);
      expect(waiting).toMatchObject({ status: "UPLOADED", claimToken: null, failureReason: null });
      expect(waiting.nextAttemptAt?.getTime()).toBeGreaterThan(Date.now() + 20_000);
      expect(await processClaim(await claimFor(id, 3))).toBe("failed");
      expect(await load(id)).toMatchObject({ status: "FAILED", failureReason: expect.stringContaining("several tries") });
      expect(console.error).toHaveBeenCalled();
    });

    it("does not repeat a request that cannot work", async () => {
      answer = () => ({ stopReason: "refusal" });
      const id = await upload();
      expect(await processClaim(await claimFor(id, 1))).toBe("failed");
      expect((await load(id)).status).toBe("FAILED");
    });

    it("stops trying a file that crashed the worker three times, without opening it again", async () => {
      const id = await upload();
      const calls = server.seen.length;
      expect(await processClaim(await claimFor(id, 4))).toBe("failed");
      expect(server.seen.length).toBe(calls);
    });

    it("throws its result away when another worker has taken over", async () => {
      const id = await upload();
      const late: Claim = await claimFor(id, 1);
      const current = await claimFor(id, 2);
      expect(await processClaim(late)).toBe("dropped");
      expect((await load(id)).extractions).toHaveLength(0);
      expect((await load(id)).claimToken).toBe(current.token);
      expect(await processClaim(current)).toBe("read");
      expect((await load(id)).extractions).toHaveLength(1);
    });

    it("leaves nothing behind when the document is deleted while it is being read", async () => {
      const id = await upload();
      let deleted: Promise<unknown> | undefined;
      answer = () => {
        deleted ??= deleteDocument({ tenantId: company.tenantId, documentId: id, deletedBy: "test" });
        return {};
      };
      const result = await processClaim(await claimFor(id));
      expect(await deleted).toBe(true);
      expect(result, JSON.stringify(vi.mocked(console.error).mock.calls)).toBe("dropped");
      expect(await adminPrisma.document.count({ where: { id } })).toBe(0);
      expect((await filesOf(company.tenantId)).filter((f) => f.includes(id))).toEqual([]);
      // Normal use, so the owner must not get an alert about it.
      expect(console.error).not.toHaveBeenCalled();
    });
  });

  describe("as a program", () => {
    function start(env: Record<string, string | undefined> = {}, args: string[] = []) {
      const program = spawn("npx", ["--no-install", "tsx", "scripts/worker.ts", ...args], {
        cwd: WEB,
        env: { ...process.env, DATABASE_URL: "", ...env },
        detached: false,
      });
      programs.push(program);
      let output = "";
      program.stdout.on("data", (d: Buffer) => (output += d.toString()));
      program.stderr.on("data", (d: Buffer) => (output += d.toString()));
      const ended = new Promise<number | null>((resolve) => program.once("exit", (code) => resolve(code)));
      return { program, ended, output: () => output };
    }
    async function until(check: () => Promise<boolean> | boolean): Promise<void> {
      for (let i = 0; i < 200; i++) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error("waited too long");
    }

    it("runs without the admin login, and finishes the document in hand when asked to stop", async () => {
      // Slow answers, so the signal arrives while the document is being read. That also keeps this
      // program from going on to documents that belong to other tests.
      answer = () => ({ delayMs: 400 });
      const id = await upload(FIRST);
      const { program, ended, output } = start();
      await until(async () => (await load(id)).status === "EXTRACTING");
      program.kill("SIGTERM");
      expect(await ended).toBe(0);
      expect((await load(id)).status).toBe("NEEDS_REVIEW");
      expect(output()).toContain("worker.stopped");
      expect(output()).not.toMatch(/Acme|x\.pdf|110\.00/);
    });

    it("refuses to start with the admin login", async () => {
      const { ended, output } = start({ WORKER_DATABASE_URL: process.env.DATABASE_URL });
      expect(await ended).toBe(1);
      expect(output()).toContain("Refusing to start: WORKER_DATABASE_URL");
    });
  });
});
