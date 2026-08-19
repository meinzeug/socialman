CREATE UNIQUE INDEX "moderation_bulk_previews_workspaceId_idempotencyKey_key"
  ON "moderation_bulk_previews"("workspaceId", "idempotencyKey");
