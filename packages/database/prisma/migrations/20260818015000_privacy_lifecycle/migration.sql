CREATE TYPE "PrivacyExportStatus" AS ENUM (
  'QUEUED', 'PROCESSING', 'READY', 'FAILED', 'EXPIRED'
);

CREATE TYPE "WorkspaceDeletionStatus" AS ENUM (
  'PENDING', 'PROCESSING', 'FAILED'
);

ALTER TABLE "workspaces"
  ADD COLUMN "deletionScheduledAt" TIMESTAMPTZ(3),
  ADD COLUMN "deletionStartedAt" TIMESTAMPTZ(3);

CREATE TABLE "workspace_retention_policies" (
  "workspaceId" UUID NOT NULL,
  "rawPayloadDays" INTEGER NOT NULL DEFAULT 30,
  "commentRetentionDays" INTEGER NOT NULL DEFAULT 730,
  "analyticsRetentionDays" INTEGER NOT NULL DEFAULT 730,
  "aiPayloadDays" INTEGER NOT NULL DEFAULT 90,
  "notificationDays" INTEGER NOT NULL DEFAULT 180,
  "auditDays" INTEGER NOT NULL DEFAULT 2555,
  "outboxDays" INTEGER NOT NULL DEFAULT 30,
  "exportAvailabilityDays" INTEGER NOT NULL DEFAULT 7,
  "backupMaximumDays" INTEGER NOT NULL DEFAULT 35,
  "lastAppliedAt" TIMESTAMPTZ(3),
  "updatedById" UUID,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "workspace_retention_policies_pkey" PRIMARY KEY ("workspaceId"),
  CONSTRAINT "workspace_retention_policies_ranges_check" CHECK (
    "rawPayloadDays" BETWEEN 1 AND 365
    AND "commentRetentionDays" BETWEEN 30 AND 3650
    AND "analyticsRetentionDays" BETWEEN 30 AND 3650
    AND "aiPayloadDays" BETWEEN 1 AND 365
    AND "notificationDays" BETWEEN 7 AND 3650
    AND "auditDays" BETWEEN 365 AND 3650
    AND "outboxDays" BETWEEN 7 AND 365
    AND "exportAvailabilityDays" BETWEEN 1 AND 30
    AND "backupMaximumDays" BETWEEN 1 AND 365
  )
);

CREATE TABLE "privacy_exports" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "requestedById" UUID NOT NULL,
  "status" "PrivacyExportStatus" NOT NULL DEFAULT 'QUEUED',
  "objectKey" TEXT,
  "sha256" CHAR(64),
  "sizeBytes" BIGINT,
  "manifest" JSONB,
  "stateVersion" INTEGER NOT NULL DEFAULT 1,
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  "nextAttemptAt" TIMESTAMPTZ(3),
  "processingStartedAt" TIMESTAMPTZ(3),
  "errorCode" VARCHAR(100),
  "errorMessage" TEXT,
  "expiresAt" TIMESTAMPTZ(3),
  "completedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "privacy_exports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "privacy_exports_attempts_check" CHECK (
    "attemptCount" >= 0 AND "maxAttempts" BETWEEN 1 AND 20
  ),
  CONSTRAINT "privacy_exports_ready_complete_check" CHECK (
    "status" <> 'READY'
    OR ("objectKey" IS NOT NULL AND "sha256" IS NOT NULL
      AND "sizeBytes" IS NOT NULL AND "manifest" IS NOT NULL
      AND "expiresAt" IS NOT NULL AND "completedAt" IS NOT NULL)
  )
);

CREATE TABLE "workspace_deletion_requests" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "requestedById" UUID NOT NULL,
  "status" "WorkspaceDeletionStatus" NOT NULL DEFAULT 'PENDING',
  "scheduledFor" TIMESTAMPTZ(3) NOT NULL,
  "stateVersion" INTEGER NOT NULL DEFAULT 1,
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 10,
  "nextAttemptAt" TIMESTAMPTZ(3),
  "processingStartedAt" TIMESTAMPTZ(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "workspace_deletion_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "workspace_deletion_requests_attempts_check" CHECK (
    "attemptCount" >= 0 AND "maxAttempts" BETWEEN 1 AND 100
  )
);

CREATE TABLE "privacy_deletion_receipts" (
  "id" UUID NOT NULL,
  "workspaceIdHash" CHAR(64) NOT NULL,
  "requestId" UUID NOT NULL,
  "requestedAt" TIMESTAMPTZ(3) NOT NULL,
  "completedAt" TIMESTAMPTZ(3) NOT NULL,
  "backupExpiryExpectedAt" TIMESTAMPTZ(3) NOT NULL,
  "deletedObjectCount" INTEGER NOT NULL,
  "deletionCounts" JSONB NOT NULL,
  "receiptHash" CHAR(64) NOT NULL,
  CONSTRAINT "privacy_deletion_receipts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "privacy_deletion_receipts_object_count_check" CHECK ("deletedObjectCount" >= 0)
);

CREATE UNIQUE INDEX "privacy_exports_objectKey_key"
  ON "privacy_exports"("objectKey");
CREATE UNIQUE INDEX "privacy_exports_workspaceId_id_key"
  ON "privacy_exports"("workspaceId", "id");
CREATE INDEX "privacy_exports_workspaceId_createdAt_idx"
  ON "privacy_exports"("workspaceId", "createdAt" DESC);
CREATE INDEX "privacy_exports_status_nextAttemptAt_createdAt_idx"
  ON "privacy_exports"("status", "nextAttemptAt", "createdAt");
CREATE UNIQUE INDEX "workspace_deletion_requests_workspaceId_key"
  ON "workspace_deletion_requests"("workspaceId");
CREATE INDEX "workspace_deletion_requests_status_scheduledFor_nextAttemptAt_idx"
  ON "workspace_deletion_requests"("status", "scheduledFor", "nextAttemptAt");
CREATE UNIQUE INDEX "privacy_deletion_receipts_workspaceIdHash_key"
  ON "privacy_deletion_receipts"("workspaceIdHash");
CREATE UNIQUE INDEX "privacy_deletion_receipts_requestId_key"
  ON "privacy_deletion_receipts"("requestId");
CREATE UNIQUE INDEX "privacy_deletion_receipts_receiptHash_key"
  ON "privacy_deletion_receipts"("receiptHash");
CREATE INDEX "privacy_deletion_receipts_completedAt_idx"
  ON "privacy_deletion_receipts"("completedAt" DESC);
CREATE INDEX "workspace_retention_policies_lastAppliedAt_idx"
  ON "workspace_retention_policies"("lastAppliedAt");

ALTER TABLE "workspace_retention_policies"
  ADD CONSTRAINT "workspace_retention_policies_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "workspace_retention_policies_updatedById_fkey"
  FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "privacy_exports"
  ADD CONSTRAINT "privacy_exports_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "privacy_exports_requestedById_fkey"
  FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "workspace_deletion_requests"
  ADD CONSTRAINT "workspace_deletion_requests_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "workspace_deletion_requests_requestedById_fkey"
  FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "workspace_retention_policies" ("workspaceId", "updatedAt")
SELECT "id", NOW() FROM "workspaces"
ON CONFLICT ("workspaceId") DO NOTHING;

ALTER TABLE "workspace_retention_policies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "workspace_retention_policies" FORCE ROW LEVEL SECURITY;
CREATE POLICY "workspace_isolation" ON "workspace_retention_policies"
  FOR ALL
  USING ("workspaceId" = "social_man"."current_workspace_id"())
  WITH CHECK ("workspaceId" = "social_man"."current_workspace_id"());

ALTER TABLE "privacy_exports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "privacy_exports" FORCE ROW LEVEL SECURITY;
CREATE POLICY "workspace_isolation" ON "privacy_exports"
  FOR ALL
  USING ("workspaceId" = "social_man"."current_workspace_id"())
  WITH CHECK ("workspaceId" = "social_man"."current_workspace_id"());

ALTER TABLE "workspace_deletion_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "workspace_deletion_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY "workspace_isolation" ON "workspace_deletion_requests"
  FOR ALL
  USING ("workspaceId" = "social_man"."current_workspace_id"())
  WITH CHECK ("workspaceId" = "social_man"."current_workspace_id"());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socialman_app') THEN
    REVOKE ALL ON "privacy_deletion_receipts" FROM socialman_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socialman_worker') THEN
    GRANT SELECT, INSERT ON "privacy_deletion_receipts" TO socialman_worker;
  END IF;
END $$;
