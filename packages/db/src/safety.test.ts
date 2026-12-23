import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it } from "vitest";
import { assertRestrictedUrl, assertRoleObeysRls, UnsafeDatabaseConfigError } from "./safety.js";
import { authDb, withTenant } from "./client.js";

const ADMIN = "postgresql://admin:pw-admin@localhost/db";
const APP = "postgresql://dep_app:pw-app@localhost/db";

describe("database configuration safety", () => {
  const clients: PrismaClient[] = [];
  const connect = (url: string | undefined) => {
    const c = new PrismaClient({ datasourceUrl: url });
    clients.push(c);
    return c;
  };
  afterAll(() => Promise.all(clients.map((c) => c.$disconnect())));

  it("refuses a missing, identical or same-user URL", () => {
    expect(() => assertRestrictedUrl("APP_DATABASE_URL", undefined, ADMIN)).toThrow(UnsafeDatabaseConfigError);
    expect(() => assertRestrictedUrl("APP_DATABASE_URL", "", ADMIN)).toThrow(UnsafeDatabaseConfigError);
    expect(() => assertRestrictedUrl("APP_DATABASE_URL", ADMIN, ADMIN)).toThrow(UnsafeDatabaseConfigError);
    expect(() => assertRestrictedUrl("APP_DATABASE_URL", `${ADMIN}?x=1`, ADMIN)).toThrow(UnsafeDatabaseConfigError);
    expect(assertRestrictedUrl("APP_DATABASE_URL", APP, ADMIN)).toBe(APP);
    expect(assertRestrictedUrl("APP_DATABASE_URL", APP, undefined)).toBe(APP);
  });

  it("never puts the connection string in the error", () => {
    for (const url of [ADMIN, "not a url pw-admin"]) {
      expect(() => assertRestrictedUrl("APP_DATABASE_URL", url, ADMIN)).toThrow(
        expect.objectContaining({ message: expect.not.stringContaining("pw-admin") }),
      );
    }
  });

  it("refuses a role that can bypass row-level security", async () => {
    await expect(assertRoleObeysRls("APP_DATABASE_URL", connect(process.env.DATABASE_URL))).rejects.toThrow(
      UnsafeDatabaseConfigError,
    );
  });

  it("accepts the restricted roles", async () => {
    await assertRoleObeysRls("APP_DATABASE_URL", connect(process.env.APP_DATABASE_URL));
    await assertRoleObeysRls("AUTH_DATABASE_URL", connect(process.env.AUTH_DATABASE_URL));
    await assertRoleObeysRls("WORKER_DATABASE_URL", connect(process.env.WORKER_DATABASE_URL));
  });

  it("gives the worker login no table, and nobody else its functions", async () => {
    const worker = connect(process.env.WORKER_DATABASE_URL);
    await expect(worker.document.findMany()).rejects.toThrow(/permission denied/);
    await expect(worker.user.findMany()).rejects.toThrow(/permission denied/);
    await expect(worker.tenant.findMany()).rejects.toThrow(/permission denied/);
    for (const url of [process.env.APP_DATABASE_URL, process.env.AUTH_DATABASE_URL]) {
      const other = connect(url);
      await expect(other.$queryRaw`SELECT * FROM worker_claim_document('t', 1)`).rejects.toThrow(/permission denied/);
      await expect(other.$queryRaw`SELECT * FROM worker_ai_spending('t', '2026-01')`).rejects.toThrow(/permission denied/);
    }
  });

  it("lets nobody make themselves an operator, and only the login side read usage", async () => {
    await expect(authDb().operator.create({ data: { userId: "any" } })).rejects.toThrow(/permission denied/);
    await expect(authDb().operator.deleteMany()).rejects.toThrow(/permission denied/);
    await expect(withTenant("any", (tx) => tx.operator.findMany())).rejects.toThrow(/permission denied/);
    const usage = `SELECT * FROM operator_company_usage('2026-01')`;
    await expect(withTenant("any", (tx) => tx.$queryRawUnsafe(usage))).rejects.toThrow(/permission denied/);
    await expect(connect(process.env.WORKER_DATABASE_URL).$queryRawUnsafe(usage)).rejects.toThrow(/permission denied/);
    await expect(authDb().$queryRawUnsafe(usage)).resolves.toBeInstanceOf(Array);
  });

  it("keeps logins and invoices apart", async () => {
    await expect(withTenant("any", (tx) => tx.user.findMany())).rejects.toThrow(/permission denied/);
    await expect(withTenant("any", (tx) => tx.tenant.findMany())).rejects.toThrow(/permission denied/);
    await expect(authDb().document.findMany()).rejects.toThrow(/permission denied/);
    await expect(authDb().extractionField.findMany()).rejects.toThrow(/permission denied/);
  });
});
