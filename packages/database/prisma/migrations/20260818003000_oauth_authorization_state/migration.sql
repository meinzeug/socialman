CREATE TABLE "oauth_authorization_states" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "brandId" UUID NOT NULL,
  "platformSlug" VARCHAR(40) NOT NULL,
  "stateHash" CHAR(64) NOT NULL,
  "codeVerifierCiphertext" BYTEA NOT NULL,
  "codeVerifierNonce" BYTEA NOT NULL,
  "codeVerifierTag" BYTEA NOT NULL,
  "codeVerifierKeyVersion" VARCHAR(100) NOT NULL,
  "redirectUri" TEXT NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "claimedAt" TIMESTAMPTZ(3),
  "consumedAt" TIMESTAMPTZ(3),
  "failureReason" VARCHAR(160),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "oauth_authorization_states_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "oauth_authorization_states_state_hash_key" UNIQUE ("stateHash"),
  CONSTRAINT "oauth_authorization_states_workspace_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "oauth_authorization_states_user_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "oauth_authorization_states_brand_fkey"
    FOREIGN KEY ("workspaceId", "brandId") REFERENCES "brands"("workspaceId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "oauth_authorization_states_workspace_user_expiry_idx"
  ON "oauth_authorization_states" ("workspaceId", "userId", "expiresAt");
CREATE INDEX "oauth_authorization_states_expiry_consumed_idx"
  ON "oauth_authorization_states" ("expiresAt", "consumedAt");

ALTER TABLE "oauth_authorization_states" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "oauth_authorization_states" FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON "oauth_authorization_states"
  FOR ALL
  USING ("workspaceId" = "social_man"."current_workspace_id"())
  WITH CHECK ("workspaceId" = "social_man"."current_workspace_id"());
