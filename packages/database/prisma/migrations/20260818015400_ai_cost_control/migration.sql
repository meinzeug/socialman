ALTER TABLE "ai_provider_configs"
  ADD COLUMN "inputPriceMicrosPerMillion" BIGINT,
  ADD COLUMN "outputPriceMicrosPerMillion" BIGINT,
  ADD COLUMN "pricingCurrency" CHAR(3),
  ADD COLUMN "pricingVersion" VARCHAR(100),
  ADD CONSTRAINT "ai_provider_configs_pricing_complete_check" CHECK (
    (
      "inputPriceMicrosPerMillion" IS NULL
      AND "outputPriceMicrosPerMillion" IS NULL
      AND "pricingCurrency" IS NULL
      AND "pricingVersion" IS NULL
    ) OR (
      "inputPriceMicrosPerMillion" IS NOT NULL
      AND "outputPriceMicrosPerMillion" IS NOT NULL
      AND "pricingCurrency" IS NOT NULL
      AND "pricingVersion" IS NOT NULL
      AND "inputPriceMicrosPerMillion" >= 0
      AND "outputPriceMicrosPerMillion" >= 0
    )
  ),
  ADD CONSTRAINT "ai_provider_configs_budget_pricing_check" CHECK (
    "monthlyBudgetMicros" IS NULL OR (
      "pricingCurrency" IS NOT NULL
      AND "budgetCurrency" = "pricingCurrency"
    )
  );

CREATE TABLE "ai_budget_reservations" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "providerConfigId" UUID NOT NULL,
  "analysisId" UUID NOT NULL,
  "windowStart" DATE NOT NULL,
  "reservedMicros" BIGINT NOT NULL,
  "actualMicros" BIGINT,
  "currency" CHAR(3) NOT NULL,
  "inputPriceMicrosPerMillion" BIGINT NOT NULL,
  "outputPriceMicrosPerMillion" BIGINT NOT NULL,
  "pricingVersion" VARCHAR(100) NOT NULL,
  "status" VARCHAR(30) NOT NULL DEFAULT 'RESERVED',
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_budget_reservations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_budget_reservations_amount_check" CHECK (
    "reservedMicros" >= 0
    AND "inputPriceMicrosPerMillion" >= 0
    AND "outputPriceMicrosPerMillion" >= 0
    AND ("actualMicros" IS NULL OR "actualMicros" >= 0)
  ),
  CONSTRAINT "ai_budget_reservations_status_check" CHECK (
    "status" IN ('RESERVED', 'COMPLETED', 'RELEASED')
  ),
  CONSTRAINT "ai_budget_reservations_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ai_budget_reservations_provider_fkey"
    FOREIGN KEY ("workspaceId", "providerConfigId")
    REFERENCES "ai_provider_configs"("workspaceId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ai_budget_reservations_analysis_fkey"
    FOREIGN KEY ("workspaceId", "analysisId")
    REFERENCES "ai_analyses"("workspaceId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ai_budget_reservations_analysisId_windowStart_key"
  ON "ai_budget_reservations"("analysisId", "windowStart");
CREATE INDEX "ai_budget_reservations_workspace_provider_window_status_idx"
  ON "ai_budget_reservations"("workspaceId", "providerConfigId", "windowStart", "status");

ALTER TABLE "ai_budget_reservations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_budget_reservations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "workspace_isolation" ON "ai_budget_reservations"
  FOR ALL
  USING ("workspaceId" = "social_man"."current_workspace_id"())
  WITH CHECK ("workspaceId" = "social_man"."current_workspace_id"());

DO $runtime_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socialman_app') THEN
    REVOKE ALL ON "ai_budget_reservations" FROM socialman_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socialman_worker') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ai_budget_reservations" TO socialman_worker;
  END IF;
END
$runtime_grants$;
