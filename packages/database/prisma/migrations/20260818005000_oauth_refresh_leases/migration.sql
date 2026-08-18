ALTER TABLE "oauth_credentials"
  ADD COLUMN "refreshClaimedAt" TIMESTAMPTZ(3),
  ADD COLUMN "refreshClaimedBy" VARCHAR(200),
  ADD COLUMN "refreshAttemptCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "refreshNextAttemptAt" TIMESTAMPTZ(3),
  ADD COLUMN "refreshLastError" VARCHAR(160);

CREATE INDEX "oauth_credentials_access_expiry_refresh_idx"
  ON "oauth_credentials" (
    "accessExpiresAt", "refreshNextAttemptAt", "refreshClaimedAt"
  );
