import { PrismaClient, Prisma } from "@prisma/client";
import { assertRestrictedUrl, assertRoleObeysRls } from "./safety.js";

export * from "@prisma/client";

export type TenantScopedClient = Prisma.TransactionClient;

type Slot = "app" | "auth" | "worker";
const ENV_NAME: Record<Slot, "APP_DATABASE_URL" | "AUTH_DATABASE_URL" | "WORKER_DATABASE_URL"> = {
  app: "APP_DATABASE_URL",
  auth: "AUTH_DATABASE_URL",
  worker: "WORKER_DATABASE_URL",
};

// Kept on globalThis so Next.js hot reloads reuse connections instead of leaking them.
const store = globalThis as typeof globalThis & {
  __depClients?: Partial<Record<Slot, PrismaClient>>;
  __depVerified?: Partial<Record<Slot, Promise<void>>>;
};

function client(slot: Slot): PrismaClient {
  const clients = (store.__depClients ??= {});
  const name = ENV_NAME[slot];
  return (clients[slot] ??= new PrismaClient({
    datasourceUrl: assertRestrictedUrl(name, process.env[name], process.env.DATABASE_URL),
  }));
}

/** Checks once per process that the role cannot bypass RLS. A failed check is retried, never cached. */
function verified(slot: Slot): Promise<void> {
  const checks = (store.__depVerified ??= {});
  return (checks[slot] ??= assertRoleObeysRls(ENV_NAME[slot], client(slot)).catch((err: unknown) => {
    delete checks[slot];
    throw err;
  }));
}

/** Throws unless the restricted connections this program uses are present and safe. Called at startup. */
export async function assertSafeDatabaseConfig(program: "web" | "worker" = "web"): Promise<void> {
  await Promise.all([verified("app"), verified(program === "web" ? "auth" : "worker")]);
}

/** For worker.ts only: the login that can hand out documents of every company, and nothing else. */
export async function workerDb(): Promise<PrismaClient> {
  await verified("worker");
  return client("worker");
}

export async function disconnectAll(): Promise<void> {
  await Promise.all(Object.values(store.__depClients ?? {}).map((c) => c.$disconnect()));
}

/**
 * Login, team and rate-limit data, as the `dep_auth` role. That role has no
 * access to invoice data, and `dep_app` has none to these tables.
 */
export function authDb(): PrismaClient {
  return client("auth");
}

/**
 * Runs `fn` as the `dep_app` role with `app.tenant_id` set for one transaction,
 * so row-level security scopes every query inside it to `tenantId`.
 *
 * `tenantId` must come from the server-side session (or from the worker's
 * queue), never from the browser. `set_config` is used because `SET LOCAL`
 * does not accept a bound parameter.
 */
export async function withTenant<T>(
  tenantId: string,
  fn: (tx: TenantScopedClient) => Promise<T>,
): Promise<T> {
  await verified("app");
  return client("app").$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  });
}

/** Can the website reach its data? For the health check: never throws, and says no more than yes or no. */
export async function databaseAnswers(): Promise<boolean> {
  try {
    await Promise.all([client("app").$queryRaw`SELECT 1`, client("auth").$queryRaw`SELECT 1`]);
    return true;
  } catch {
    return false;
  }
}
