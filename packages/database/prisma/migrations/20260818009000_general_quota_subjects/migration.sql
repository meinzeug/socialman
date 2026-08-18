ALTER TABLE "provider_quota_debits"
  ADD COLUMN "subjectType" VARCHAR(60),
  ADD COLUMN "subjectId" UUID;

UPDATE "provider_quota_debits"
SET "subjectType" = 'PUBLISHING_TARGET', "subjectId" = "publishingTargetId";

ALTER TABLE "provider_quota_debits"
  ALTER COLUMN "subjectType" SET NOT NULL,
  ALTER COLUMN "subjectId" SET NOT NULL,
  ALTER COLUMN "publishingTargetId" DROP NOT NULL;

DROP INDEX "provider_quota_debits_publishingTargetId_operationKey_key";
CREATE UNIQUE INDEX "provider_quota_debits_subject_operation_key"
  ON "provider_quota_debits"("workspaceId", "subjectType", "subjectId", "operationKey");
