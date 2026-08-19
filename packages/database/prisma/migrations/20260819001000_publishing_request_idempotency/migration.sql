ALTER TABLE "publishing_jobs"
  ADD COLUMN "idempotencyKey" VARCHAR(200);

UPDATE "publishing_jobs"
SET "idempotencyKey" = 'legacy:' || "id"::text
WHERE "idempotencyKey" IS NULL;

ALTER TABLE "publishing_jobs"
  ALTER COLUMN "idempotencyKey" SET NOT NULL;

CREATE UNIQUE INDEX "publishing_jobs_workspaceId_idempotencyKey_key"
  ON "publishing_jobs"("workspaceId", "idempotencyKey");
