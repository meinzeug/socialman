ALTER TABLE "ai_analyses"
  ADD COLUMN "stateVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "attemptCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN "nextAttemptAt" TIMESTAMPTZ(3),
  ADD COLUMN "processingStartedAt" TIMESTAMPTZ(3),
  ADD COLUMN "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

DROP INDEX "ai_analyses_workspaceId_status_createdAt_idx";
CREATE INDEX "ai_analyses_workspaceId_status_nextAttemptAt_createdAt_idx"
  ON "ai_analyses"("workspaceId", "status", "nextAttemptAt", "createdAt");

ALTER TABLE "moderation_actions"
  ADD COLUMN "requestedPayload" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "stateVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "attemptCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN "nextAttemptAt" TIMESTAMPTZ(3),
  ADD COLUMN "executionStartedAt" TIMESTAMPTZ(3),
  ADD COLUMN "lastErrorCategory" VARCHAR(80),
  ADD COLUMN "lastErrorMessage" TEXT,
  ADD COLUMN "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

DROP INDEX "moderation_actions_workspaceId_status_createdAt_idx";
CREATE INDEX "moderation_actions_workspaceId_status_nextAttemptAt_createdAt_idx"
  ON "moderation_actions"("workspaceId", "status", "nextAttemptAt", "createdAt" DESC);

ALTER TABLE "ai_analyses"
  ADD CONSTRAINT "ai_analyses_attemptCount_check"
  CHECK ("attemptCount" >= 0 AND "maxAttempts" BETWEEN 1 AND 20);

ALTER TABLE "moderation_actions"
  ADD CONSTRAINT "moderation_actions_attemptCount_check"
  CHECK ("attemptCount" >= 0 AND "maxAttempts" BETWEEN 1 AND 20);
