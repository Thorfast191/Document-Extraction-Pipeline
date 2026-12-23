// No test may reach a real AI service, even with a real key set. Tests that need one start a fake.
process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:9";
process.env.ANTHROPIC_API_KEY = "test-key";

// Tests create and delete companies. They must never run against real data.
const name = URL.canParse(process.env.DATABASE_URL ?? "") ? new URL(process.env.DATABASE_URL ?? "").pathname.slice(1) : "";
// One exception: the attack tests against the running staging site (deploy/inbox.sh staging attack).
const attackOnStaging = process.env.INBOX_ENV === "staging" && Boolean(process.env.ATTACK_URL);
if (process.env.DATABASE_URL && !name.includes("test") && !attackOnStaging) {
  throw new Error(`Tests need their own database with "test" in its name (docs/RUNBOOK.md). Refusing to use "${name}".`);
}
