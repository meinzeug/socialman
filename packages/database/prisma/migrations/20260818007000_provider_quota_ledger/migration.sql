CREATE TABLE "provider_quota_buckets" (
  "id" UUID NOT NULL,
  "platformSlug" VARCHAR(40) NOT NULL,
  "bucketKey" VARCHAR(200) NOT NULL,
  "quotaType" VARCHAR(100) NOT NULL,
  "limit" BIGINT NOT NULL,
  "consumed" BIGINT NOT NULL DEFAULT 0,
  "windowStartedAt" TIMESTAMPTZ(3) NOT NULL,
  "resetAt" TIMESTAMPTZ(3) NOT NULL,
  "sourceUrl" VARCHAR(1000) NOT NULL,
  "observedAt" TIMESTAMPTZ(3) NOT NULL,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "provider_quota_buckets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "provider_quota_buckets_limit_check" CHECK ("limit" > 0),
  CONSTRAINT "provider_quota_buckets_consumed_check" CHECK ("consumed" >= 0 AND "consumed" <= "limit"),
  CONSTRAINT "provider_quota_buckets_window_check" CHECK ("resetAt" > "windowStartedAt")
);

CREATE UNIQUE INDEX "provider_quota_buckets_bucketKey_key"
  ON "provider_quota_buckets"("bucketKey");
CREATE INDEX "provider_quota_buckets_platformSlug_quotaType_resetAt_idx"
  ON "provider_quota_buckets"("platformSlug", "quotaType", "resetAt");

CREATE TABLE "provider_quota_debits" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "publishingTargetId" UUID NOT NULL,
  "providerQuotaBucketId" UUID NOT NULL,
  "operationKey" VARCHAR(240) NOT NULL,
  "units" BIGINT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "provider_quota_debits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "provider_quota_debits_units_check" CHECK ("units" > 0),
  CONSTRAINT "provider_quota_debits_workspaceId_fkey" FOREIGN KEY ("workspaceId")
    REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "provider_quota_debits_workspaceId_publishingTargetId_fkey"
    FOREIGN KEY ("workspaceId", "publishingTargetId")
    REFERENCES "publishing_targets"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "provider_quota_debits_providerQuotaBucketId_fkey"
    FOREIGN KEY ("providerQuotaBucketId") REFERENCES "provider_quota_buckets"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "provider_quota_debits_publishingTargetId_operationKey_key"
  ON "provider_quota_debits"("publishingTargetId", "operationKey");
CREATE INDEX "provider_quota_debits_workspaceId_createdAt_idx"
  ON "provider_quota_debits"("workspaceId", "createdAt" DESC);
CREATE INDEX "provider_quota_debits_providerQuotaBucketId_createdAt_idx"
  ON "provider_quota_debits"("providerQuotaBucketId", "createdAt" DESC);

ALTER TABLE "provider_quota_debits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "provider_quota_debits" FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON "provider_quota_debits"
  FOR ALL
  USING ("workspaceId" = "social_man"."current_workspace_id"())
  WITH CHECK ("workspaceId" = "social_man"."current_workspace_id"());

DO $roles$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socialman_app') THEN
    REVOKE ALL ON "provider_quota_buckets" FROM socialman_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socialman_worker') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "provider_quota_buckets" TO socialman_worker;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "provider_quota_debits" TO socialman_worker;
  END IF;
END
$roles$;
