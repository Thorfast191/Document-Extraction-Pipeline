import { PrismaClient } from "@prisma/client";

/**
 * Admin client: connects with DATABASE_URL, which BYPASSES row-level security.
 * For migrations, seeding, operator scripts and tests only. The web app must
 * never import this file (apps/web/app/api/route-coverage.test.ts checks).
 */
export const adminPrisma = new PrismaClient();
