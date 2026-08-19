CREATE TABLE "moderation_bulk_previews" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "requestedById" UUID NOT NULL,
  "tokenHash" CHAR(64) NOT NULL,
  "action" VARCHAR(40) NOT NULL,
  "reason" TEXT NOT NULL,
  "commentIds" UUID[] NOT NULL,
  "preview" JSONB NOT NULL,
  "idempotencyKey" VARCHAR(200),
  "result" JSONB,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "consumedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "moderation_bulk_previews_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "moderation_bulk_previews_action_check"
    CHECK ("action" IN ('IGNORE', 'FLAG', 'HIDE', 'DELETE', 'ANALYZE')),
  CONSTRAINT "moderation_bulk_previews_comment_count_check"
    CHECK (cardinality("commentIds") BETWEEN 1 AND 100),
  CONSTRAINT "moderation_bulk_previews_preview_object_check"
    CHECK (jsonb_typeof("preview") = 'array'),
  CONSTRAINT "moderation_bulk_previews_result_array_check"
    CHECK ("result" IS NULL OR jsonb_typeof("result") = 'array'),
  CONSTRAINT "moderation_bulk_previews_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE,
  CONSTRAINT "moderation_bulk_previews_requestedById_fkey"
    FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE CASCADE
);

CREATE UNIQUE INDEX "moderation_bulk_previews_tokenHash_key"
  ON "moderation_bulk_previews"("tokenHash");
CREATE UNIQUE INDEX "moderation_bulk_previews_workspaceId_id_key"
  ON "moderation_bulk_previews"("workspaceId", "id");
CREATE INDEX "moderation_bulk_previews_workspaceId_expiresAt_consumedAt_idx"
  ON "moderation_bulk_previews"("workspaceId", "expiresAt", "consumedAt");

ALTER TABLE "moderation_bulk_previews" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "moderation_bulk_previews" FORCE ROW LEVEL SECURITY;
CREATE POLICY "workspace_isolation" ON "moderation_bulk_previews"
  FOR ALL
  USING ("workspaceId" = "social_man"."current_workspace_id"())
  WITH CHECK ("workspaceId" = "social_man"."current_workspace_id"());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socialman_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "moderation_bulk_previews" TO socialman_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socialman_worker') THEN
    GRANT SELECT, DELETE ON "moderation_bulk_previews" TO socialman_worker;
  END IF;
END $$;
