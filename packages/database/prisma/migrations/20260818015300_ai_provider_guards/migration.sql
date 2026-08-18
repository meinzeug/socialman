WITH ranked AS (
  SELECT "id", ROW_NUMBER() OVER (
    PARTITION BY "workspaceId" ORDER BY "createdAt" ASC, "id" ASC
  ) AS position
  FROM "ai_provider_configs"
  WHERE "enabled" = true
)
UPDATE "ai_provider_configs" AS config
SET "enabled" = false, "updatedAt" = NOW()
FROM ranked
WHERE config."id" = ranked."id" AND ranked.position > 1;

ALTER TABLE "ai_provider_configs"
  ADD CONSTRAINT "ai_provider_configs_type_check" CHECK (
    "providerType" IN ('DETERMINISTIC_MOCK', 'OPENAI', 'OPENROUTER', 'OPENAI_COMPATIBLE')
  ),
  ADD CONSTRAINT "ai_provider_configs_ranges_check" CHECK (
    "temperature" BETWEEN 0 AND 2
    AND "maxOutputTokens" BETWEEN 16 AND 32768
    AND "timeoutMs" BETWEEN 1000 AND 120000
    AND ("monthlyBudgetMicros" IS NULL OR "monthlyBudgetMicros" > 0)
    AND (("monthlyBudgetMicros" IS NULL) = ("budgetCurrency" IS NULL))
  ),
  ADD CONSTRAINT "ai_provider_configs_credential_complete_check" CHECK (
    ("credentialCiphertext" IS NULL AND "credentialNonce" IS NULL
      AND "credentialTag" IS NULL AND "wrappedDataKey" IS NULL AND "keyVersion" IS NULL)
    OR
    ("credentialCiphertext" IS NOT NULL AND "credentialNonce" IS NOT NULL
      AND "credentialTag" IS NOT NULL AND "wrappedDataKey" IS NOT NULL AND "keyVersion" IS NOT NULL)
  );

CREATE UNIQUE INDEX "ai_provider_configs_one_enabled_per_workspace_key"
  ON "ai_provider_configs"("workspaceId") WHERE "enabled" = true;
