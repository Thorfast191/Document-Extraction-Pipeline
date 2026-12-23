-- A document waiting because a monthly AI spending limit is reached.
ALTER TYPE "DocumentStatus" ADD VALUE 'PAUSED';

-- Overrides the default monthly limit for one company.
ALTER TABLE "tenants" ADD COLUMN "ai_monthly_limit_usd" DECIMAL(10,2);

-- What each company's documents cost to read, per calendar month (UTC). Kept when documents
-- or companies are deleted, so deleting can never win back spending room.
CREATE TABLE "ai_spending" (
    "tenant_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "cost_usd" DECIMAL(14,6) NOT NULL DEFAULT 0,
    "documents" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ai_spending_pkey" PRIMARY KEY ("tenant_id","month")
);
CREATE INDEX "ai_spending_month_idx" ON "ai_spending"("month");

ALTER TABLE "ai_spending" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ai_spending" USING (tenant_id = current_setting('app.tenant_id', true));
