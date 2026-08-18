ALTER TABLE "publishing_targets"
  ADD COLUMN "providerStateCiphertext" BYTEA,
  ADD COLUMN "providerStateNonce" BYTEA,
  ADD COLUMN "providerStateTag" BYTEA,
  ADD COLUMN "providerStateKeyVersion" VARCHAR(100);

ALTER TABLE "publishing_targets"
  ADD CONSTRAINT "publishing_targets_provider_state_complete_check"
  CHECK (
    ("providerStateCiphertext" IS NULL AND "providerStateNonce" IS NULL
      AND "providerStateTag" IS NULL AND "providerStateKeyVersion" IS NULL)
    OR
    ("providerStateCiphertext" IS NOT NULL AND "providerStateNonce" IS NOT NULL
      AND "providerStateTag" IS NOT NULL AND "providerStateKeyVersion" IS NOT NULL)
  );
