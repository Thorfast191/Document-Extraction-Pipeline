import { randomUUID } from "node:crypto";
import { adminPrisma } from "@dep/db/admin";
import { afterAll, describe, expect, it } from "vitest";
import { ensureDocumentType } from "./company";

describe("creating a company", () => {
  const key = `test-${randomUUID()}`;
  afterAll(async () => {
    await adminPrisma.documentType.deleteMany({ where: { key } });
    await adminPrisma.$disconnect();
  });

  it("works on an empty database when two are created at the same moment", async () => {
    const ids = await Promise.all(Array.from({ length: 5 }, () => ensureDocumentType(key, "Test")));
    expect(new Set(ids).size).toBe(1);
  });
});
