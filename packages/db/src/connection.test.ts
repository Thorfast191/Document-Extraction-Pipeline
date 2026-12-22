import { describe, expect, it } from "vitest";
import { connectionFor, toolError } from "../scripts/connection.js";

describe("backup connection", () => {
  it("keeps the password out of the command line", () => {
    const { url, env } = connectionFor("postgresql://admin:p%40ss@db:5432/app?host=/run/pg");
    expect(url).toBe("postgresql://admin@db:5432/app?host=/run/pg");
    expect(env.PGPASSWORD).toBe("p@ss");
  });

  it("reports what the tool said, never the command", () => {
    const err = Object.assign(new Error("Command failed: pg_dump --dbname=postgresql://a:secret@h/d"), { stderr: "version mismatch\n" });
    expect(toolError(err)).toBe("version mismatch");
    expect(toolError(new Error("postgresql://a:secret@h/d"))).toBe("Unknown error.");
  });
});
