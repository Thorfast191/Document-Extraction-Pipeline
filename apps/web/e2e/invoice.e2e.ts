import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startWorker } from "./setup";

const WEB = path.resolve(__dirname, "..");
const INVOICES = path.resolve(WEB, "../../fixtures/invoices");
const PASSWORD = "correct horse battery staple";
const SHOTS = process.env.E2E_SHOTS;

let worker: Awaited<ReturnType<typeof startWorker>>;
test.beforeAll(async () => {
  worker = await startWorker();
});
test.afterAll(() => worker.stop());

// Nothing the page does may be blocked by our own security rules, or crash.
let problems: string[];
test.beforeEach(({ page }) => {
  problems = [];
  page.on("pageerror", (err) => problems.push(err.message));
  page.on("console", (message) => {
    if (/Content Security Policy|hydrat/i.test(message.text())) problems.push(message.text());
  });
});
test.afterEach(() => expect(problems).toEqual([]));

const shot = (page: Page, name: string) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }) : null);

/** Creates a company the way the operator does, and opens the invitation link it prints. */
async function join(page: Page, companyName = "Demo Company"): Promise<string> {
  const email = `e2e-${randomUUID()}@example.test`;
  const env = { ...process.env, SMTP_URL: "" };
  const output = execFileSync("npx", ["--no-install", "tsx", "scripts/create-company.ts", companyName, email], { cwd: WEB, env }).toString();
  await page.goto(/http\S+#\S+/.exec(output)?.[0] ?? "");
  await page.getByLabel("Your name").fill("Olivia Owner");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Invoices" })).toBeVisible();
  return email;
}

const choose = (page: Page, ...files: Array<string | { name: string; mimeType: string; buffer: Buffer }>) =>
  page.locator("input[type=file]").setInputFiles(files as string[]);

test("invitation, upload, correct, approve, export, delete", async ({ page }) => {
  await join(page);
  await expect(page.getByText("No invoices yet")).toBeVisible();
  expect(page.url()).not.toContain("#"); // the invitation code does not stay in the address bar

  // Upload: one good file, one fake.
  await choose(page, `${INVOICES}/AzureInterior.pdf`);
  await choose(page, { name: "fake.pdf", mimeType: "application/pdf", buffer: Buffer.from("not a pdf") });
  await expect(page.getByText("Only PDF, JPG and PNG files can be read.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Azure Interior" })).toBeVisible();

  // The same file again: warned, then added on purpose.
  await choose(page, `${INVOICES}/AzureInterior.pdf`);
  await expect(page.getByText("This file was already added.")).toBeVisible();
  await shot(page, "1-duplicate-upload");
  await page.getByRole("button", { name: "Add it again anyway" }).click();
  await expect(page.getByRole("link", { name: "Azure Interior" })).toHaveCount(2);

  // Correct and approve.
  await page.getByRole("link", { name: "Azure Interior" }).last().click();
  await expect(page.getByText("This may be a duplicate")).toBeVisible();
  await page.getByLabel("Billed to").fill("Deco Addict");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Billed to saved.")).toBeVisible();
  await shot(page, "2-review");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByRole("button", { name: "Approve anyway" }).click();

  // It moves on to the next one by itself.
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  await expect(page.getByLabel("Billed to")).toHaveValue("Wrong Name Ltd");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByRole("button", { name: "Approve anyway" }).click();
  await expect(page.getByText("Nothing else is waiting for review")).toBeVisible();

  // Export both.
  await page.getByRole("link", { name: "All invoices" }).click();
  await page.getByLabel("Select all approved invoices on this page").check();
  await expect(page.getByText("2 invoices selected")).toBeVisible();
  await shot(page, "3-export");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download CSV" }).click()]);
  const csv = readFileSync(await download.path(), "utf8");
  expect(csv).toContain("Deco Addict");
  expect(csv).toContain("Wrong Name Ltd");

  // Search, then delete.
  await page.getByRole("searchbox").fill("nothing like this");
  await expect(page.getByText("No invoices match")).toBeVisible();
  await page.getByRole("searchbox").fill("azure");
  await page.getByRole("link", { name: "Azure Interior" }).first().click();
  await page.getByRole("button", { name: "Delete…" }).click();
  await page.getByRole("button", { name: "Delete for good" }).click();
  await expect(page.getByRole("heading", { name: "Invoices" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Azure Interior" })).toHaveCount(1);
});

test("works on a phone, without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await join(page);
  await choose(page, `${INVOICES}/AzureInterior.pdf`);
  await expect(page.getByRole("link", { name: "Azure Interior" })).toBeVisible();
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(await fits()).toBe(true);
  await shot(page, "4-phone-inbox");
  await page.getByRole("link", { name: "Azure Interior" }).click();
  await expect(page.getByLabel("Billed to")).toBeVisible();
  expect(await fits()).toBe(true);
  await shot(page, "5-phone-review");
  await page.goto("/settings");
  expect(await fits()).toBe(true);
  await shot(page, "6-phone-settings");
});

test("works with the keyboard only", async ({ page }) => {
  await join(page);
  await choose(page, `${INVOICES}/AzureInterior.pdf`);
  const link = page.getByRole("link", { name: "Azure Interior" });
  await expect(link).toBeVisible();

  const tabTo = async (name: string) => {
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press("Tab");
      const focused = await page.evaluate(() => {
        const el = document.activeElement;
        return el instanceof HTMLInputElement ? (el.labels?.[0]?.textContent ?? el.ariaLabel) : el?.textContent;
      });
      if (focused?.trim() === name) return;
    }
    throw new Error(`"${name}" cannot be reached with Tab`);
  };
  await tabTo("Azure Interior");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Billed to")).toBeVisible();
  await tabTo("Billed to");
  await page.keyboard.type("Deco Addict"); // tabbing into a field selects what is there
  await page.keyboard.press("Enter");
  await expect(page.getByText("Billed to saved.")).toBeVisible();
  await expect(page.getByLabel("Billed to")).toHaveValue("Deco Addict");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByRole("button", { name: "Approve anyway" })).toBeEnabled();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByText("Nothing else is waiting for review")).toBeVisible();
});

test("the owner downloads everything, then deletes the account", async ({ page }) => {
  const email = await join(page, "Closing Down Ltd");
  await choose(page, `${INVOICES}/AzureInterior.pdf`);
  await expect(page.getByRole("link", { name: "Azure Interior" })).toBeVisible();
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByText("Invoices read this month: 1")).toBeVisible();
  await shot(page, "7-settings");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download everything" }).click(),
  ]);
  expect(execFileSync("unzip", ["-Z1", await download.path()]).toString()).toContain("original.pdf");

  await page.getByRole("button", { name: "Delete the account…" }).click();
  await page.getByLabel(/Type the company name/).fill("Closing Down Ltd");
  await page.getByLabel("Your password").fill(PASSWORD);
  await page.getByRole("button", { name: "Delete everything for good" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
});

test("the dashboard shows what is waiting, and the admin page only opens for an admin", async ({ page }) => {
  const company = `Dashboard ${randomUUID().slice(0, 8)}`;
  const email = await join(page, company);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  const menu = page.getByRole("navigation", { name: "Main" });

  await menu.getByRole("link", { name: "Dashboard" }).click();
  await expect(page.getByText("Nothing is waiting.")).toBeVisible();
  await page.getByRole("link", { name: "Add invoices" }).click();
  await choose(page, `${INVOICES}/AzureInterior.pdf`);
  await expect(page.getByRole("link", { name: "Azure Interior" })).toBeVisible();

  // From a number on the dashboard to the invoices it counts, and back to all of them.
  await menu.getByRole("link", { name: "Dashboard" }).click();
  await expect(page.getByText(`${email} added Azure Interior`)).toBeVisible();
  await shot(page, "8-dashboard");
  await page.getByRole("link", { name: "Needs review 1" }).click();
  await expect(page.getByRole("button", { name: "Needs review 1" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("link", { name: "Azure Interior" })).toBeVisible();
  await menu.getByRole("link", { name: "Invoices" }).click();
  await expect(page.getByRole("button", { name: "All 1" })).toHaveAttribute("aria-pressed", "true");

  // An owner is not an admin.
  await expect(menu.getByRole("link", { name: "Admin" })).toHaveCount(0);
  expect((await page.goto("/admin"))?.status()).toBe(404);
  await expect(page.getByText("Add a company")).toHaveCount(0);

  execFileSync("npx", ["--no-install", "tsx", "scripts/set-operator.ts", "add", email], { cwd: WEB });
  await page.goto("/");
  await menu.getByRole("link", { name: "Admin" }).click();
  await expect(page.getByRole("heading", { name: "Admin" })).toBeVisible();
  await expect(page.getByRole("link", { name: company })).toBeVisible();
  await expect(page.getByText("Azure Interior")).toHaveCount(0);

  const added = `Added ${randomUUID().slice(0, 8)}`;
  await page.getByLabel("Company name").fill(added);
  await page.getByLabel("Owner's email").fill(`e2e-${randomUUID()}@example.test`);
  await page.getByRole("button", { name: "Add and invite the owner" }).click();
  await expect(page.getByLabel("Invitation link")).toHaveValue(/\/invite#/);
  await shot(page, "9-admin");
  await page.getByRole("link", { name: added }).click();
  await expect(page.getByText("has not joined yet")).toBeVisible();
  await page.getByLabel("US dollars per month").fill("7.50");
  await page.getByRole("button", { name: "Save limit" }).click();
  await expect(page.getByText("Limit saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("US dollars per month")).toHaveValue("7.5");
  await shot(page, "10-admin-company");

  await page.setViewportSize({ width: 375, height: 740 });
  for (const [address, name] of [["/admin", "11-phone-admin"], ["/dashboard", "12-phone-dashboard"]] as const) {
    await page.goto(address);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await fits(), address).toBe(true);
    await shot(page, name);
  }
});
