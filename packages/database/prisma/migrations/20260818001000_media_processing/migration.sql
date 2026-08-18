ALTER TABLE "media_assets"
  ADD COLUMN "declaredSizeBytes" BIGINT,
  ADD COLUMN "uploadExpiresAt" TIMESTAMPTZ(3),
  ADD COLUMN "uploadedAt" TIMESTAMPTZ(3),
  ADD COLUMN "stateVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "attemptCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN "nextAttemptAt" TIMESTAMPTZ(3),
  ADD COLUMN "processingStartedAt" TIMESTAMPTZ(3),
  ADD COLUMN "lastErrorCategory" VARCHAR(80),
  ADD COLUMN "lastErrorMessage" TEXT;

DROP INDEX "media_assets_workspaceId_state_createdAt_idx";
CREATE INDEX "media_assets_workspaceId_state_nextAttemptAt_createdAt_idx"
  ON "media_assets"("workspaceId", "state", "nextAttemptAt", "createdAt" DESC);

ALTER TABLE "media_assets"
  ADD CONSTRAINT "media_assets_processing_attempts_check"
  CHECK ("attemptCount" >= 0 AND "maxAttempts" BETWEEN 1 AND 20),
  ADD CONSTRAINT "media_assets_declared_size_check"
  CHECK ("declaredSizeBytes" IS NULL OR "declaredSizeBytes" BETWEEN 1 AND 5368709120),
  ADD CONSTRAINT "media_assets_size_check"
  CHECK ("sizeBytes" IS NULL OR "sizeBytes" BETWEEN 0 AND 5368709120);
