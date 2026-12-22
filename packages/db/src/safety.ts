import { PrismaClient } from "@prisma/client";

export class UnsafeDatabaseConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeDatabaseConfigError";
  }
}

/** Rejects a URL that is missing or points at the admin role. Never includes the URL in the message. */
export function assertRestrictedUrl(name: string, url: string | undefined, adminUrl: string | undefined): string {
  if (!url) {
    throw new UnsafeDatabaseConfigError(`${name} is not set. Refusing to start without a restricted database role.`);
  }
  let user: string;
  try {
    user = new URL(url).username;
  } catch {
    throw new UnsafeDatabaseConfigError(`${name} is not a valid database URL.`);
  }
  if (adminUrl) {
    if (url === adminUrl) {
      throw new UnsafeDatabaseConfigError(`${name} is the same as DATABASE_URL, which bypasses tenant isolation.`);
    }
    if (URL.canParse(adminUrl) && new URL(adminUrl).username === user) {
      throw new UnsafeDatabaseConfigError(`${name} uses the same database user as DATABASE_URL.`);
    }
  }
  return url;
}

interface RoleFacts {
  is_super: boolean;
  bypasses_rls: boolean;
  owns_protected_tables: boolean;
}

/**
 * Asks the database itself whether the connected role can get around row-level
 * security: superuser, BYPASSRLS, or (a member of) the owner of a protected table.
 */
export async function assertRoleObeysRls(name: string, client: PrismaClient): Promise<void> {
  const rows = await client.$queryRaw<RoleFacts[]>`
    SELECT r.rolsuper AS is_super,
           r.rolbypassrls AS bypasses_rls,
           EXISTS (
             SELECT 1 FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relrowsecurity
               AND pg_has_role(current_user, c.relowner, 'MEMBER')
           ) AS owns_protected_tables
    FROM pg_roles r WHERE r.rolname = current_user`;
  const facts = rows[0];
  if (!facts || facts.is_super || facts.bypasses_rls || facts.owns_protected_tables) {
    throw new UnsafeDatabaseConfigError(
      `${name} connects as a role that can bypass row-level security. Use the role made by create-roles.sql.`,
    );
  }
}
