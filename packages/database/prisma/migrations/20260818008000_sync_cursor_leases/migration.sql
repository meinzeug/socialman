ALTER TABLE "sync_cursors"
  ADD COLUMN "stateVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "cycleStartedAt" TIMESTAMPTZ(3),
  ADD COLUMN "syncClaimedAt" TIMESTAMPTZ(3),
  ADD COLUMN "syncClaimedBy" VARCHAR(200);

CREATE INDEX "sync_cursors_syncClaimedAt_idx" ON "sync_cursors"("syncClaimedAt");

ALTER TABLE "sync_cursors"
  ADD CONSTRAINT "sync_cursors_claim_complete_check"
  CHECK (("syncClaimedAt" IS NULL) = ("syncClaimedBy" IS NULL));
