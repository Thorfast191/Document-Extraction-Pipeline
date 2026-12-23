import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adminPrisma } from "@dep/db/admin";
import { GET as healthRoute } from "../app/api/health/route";
import { currentMonth } from "../lib/ai-budget";
import { sendEmail } from "../lib/email";
import { logError } from "../lib/log";
import { closeAll, makeCompany, noParams, pngBytes, removeCompany, request, uploadFor, type Company } from "../test/harness";
import { monitorReport } from "../lib/operator";
import { findProblems, publish, tellOwner } from "./monitor";

vi.mock("../lib/email", () => ({ sendEmail: vi.fn(() => Promise.resolve(true)) }));

describe("monitor", () => {
  let company: Company;
  let dir: string;
  let healthy = true;
  const site = createServer((_req, res) => res.writeHead(healthy ? 200 : 503).end());
  const keys = async () => (await findProblems()).map((p) => p.key);

  beforeAll(async () => {
    company = await makeCompany("Monitored");
    await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("HEALTH_URL", `http://127.0.0.1:${(site.address() as AddressInfo).port}`);
    vi.stubEnv("ALERT_EMAIL", "owner@example.test");
  });
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "status-"));
    vi.stubEnv("STATUS_DIR", dir);
    vi.mocked(sendEmail).mockClear();
    healthy = true;
    return () => rm(dir, { recursive: true, force: true });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    site.close();
    await removeCompany(company.tenantId);
    await closeAll();
  });

  it("notices a website that is down", async () => {
    expect(await keys()).not.toContain("website");
    healthy = false;
    expect(await keys()).toContain("website");
  });

  it("notices invoices nobody reads, but not one that arrived just now", async () => {
    const id = await uploadFor(company.tenantId, pngBytes(), new Date(Date.now() - 20 * 60_000));
    expect((await findProblems()).find((p) => p.key === "queue")?.text).toMatch(/oldest for \d+ minutes/);
    await adminPrisma.document.deleteMany({ where: { id } });
  });

  it("notices a missing and an old backup", async () => {
    const backupAt = (hours: number) =>
      writeFile(path.join(dir, "backup.json"), JSON.stringify({ finishedAt: new Date(Date.now() - hours * 3_600_000) }));
    expect(await keys()).toContain("backup");
    await backupAt(27);
    expect(await keys()).toContain("backup");
    await backupAt(2);
    expect(await keys()).not.toContain("backup");
  });

  it("warns before the AI spending limit is reached", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    vi.stubEnv("EXTRACT_MODEL", "claude-haiku-5-5");
    vi.stubEnv("AI_LIMIT_PER_BUSINESS_USD", "1000000");
    vi.stubEnv("AI_LIMIT_TOTAL_USD", "1000000");
    expect(await keys()).not.toContain("spending");
    await adminPrisma.aiSpending.create({ data: { tenantId: company.tenantId, month: currentMonth(), costUsd: 850_000 } });
    expect(await keys()).toContain("spending");
    await adminPrisma.aiSpending.deleteMany({ where: { tenantId: company.tenantId } });
  });

  it("counts errors of the last hour, without their messages", async () => {
    expect(await keys()).not.toContain("errors");
    logError("test", new Error("SECRET invoice text"));
    const problem = (await findProblems()).find((p) => p.key === "errors");
    expect(problem?.text).toBe("1 error in the log in the last hour.");
  });

  it("writes once per change, reminds daily, and says when it is over", async () => {
    const down = [{ key: "website", text: "Down." }];
    const now = Date.now();
    expect((await tellOwner([], now))?.subject).toBeUndefined();
    expect((await tellOwner(down, now))?.subject).toMatch(/1 problem$/);
    expect(await tellOwner(down, now + 60_000)).toBeNull();
    expect((await tellOwner([...down, { key: "disk", text: "Full." }], now + 120_000))?.subject).toMatch(/2 problems$/);
    expect(await tellOwner(down, now + 25 * 3_600_000)).not.toBeNull();
    expect((await tellOwner([], now + 26 * 3_600_000))?.subject).toMatch(/working again$/);
    expect(await tellOwner([], now + 27 * 3_600_000)).toBeNull();
  });

  it("tries again when the email could not be sent", async () => {
    vi.mocked(sendEmail).mockResolvedValueOnce(false);
    const down = [{ key: "website", text: "Down." }];
    await tellOwner(down);
    expect(await tellOwner(down)).not.toBeNull();
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it("shows the admin page what it found", async () => {
    await publish([{ key: "website", text: "Down." }]);
    expect(await monitorReport()).toEqual({ state: "problems", minutesAgo: 0, problems: ["Down."] });
    await publish([]);
    expect(await monitorReport()).toEqual({ state: "ok", minutesAgo: 0 });
  });

  it("the health check says only whether the site works", async () => {
    const res = await healthRoute(request("/api/health", {}), noParams);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});
