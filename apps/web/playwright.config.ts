import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

const PORT = 3100;
const url = `http://localhost:${PORT}`;
process.env.APP_URL = url;
// This file is read more than once; the first process picks the folder for all of them.
process.env.E2E_STORAGE_DIR ??= mkdtempSync(path.join(os.tmpdir(), "invoice-inbox-e2e-"));
process.env.STORAGE_DIR = process.env.E2E_STORAGE_DIR;

/**
 * Runs against a production build, the test database and a fake AI service.
 * Uses the Chrome that is already installed. See "Browser tests" in docs/RUNBOOK.md.
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: "*.e2e.ts",
  outputDir: "./.e2e-output",
  globalSetup: "./e2e/global.ts",
  workers: 1, // one worker program serves the whole queue
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: { baseURL: url, channel: "chrome", viewport: { width: 1280, height: 900 }, screenshot: "only-on-failure" },
  webServer: { command: `next start -p ${PORT} -H 127.0.0.1`, url: `${url}/sign-in`, reuseExistingServer: false, env: { APP_URL: url, STORAGE_DIR: process.env.E2E_STORAGE_DIR } },
});
