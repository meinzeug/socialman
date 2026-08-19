ALTER TABLE "notifications"
  ADD COLUMN "dedupeKey" VARCHAR(300);

CREATE UNIQUE INDEX "notifications_workspaceId_dedupeKey_key"
  ON "notifications"("workspaceId", "dedupeKey");
