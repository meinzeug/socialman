ALTER TABLE "content_variants"
  ADD COLUMN "thumbnailMediaId" UUID;

CREATE INDEX "content_variants_workspaceId_thumbnailMediaId_idx"
  ON "content_variants"("workspaceId", "thumbnailMediaId");

ALTER TABLE "content_variants"
  ADD CONSTRAINT "content_variants_workspaceId_thumbnailMediaId_fkey"
  FOREIGN KEY ("workspaceId", "thumbnailMediaId")
  REFERENCES "media_assets"("workspaceId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
