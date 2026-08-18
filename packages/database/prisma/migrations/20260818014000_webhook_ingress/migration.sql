ALTER TABLE "webhook_events"
  ADD COLUMN "eventType" VARCHAR(300),
  ADD COLUMN "rawPayloadCiphertext" BYTEA,
  ADD COLUMN "rawPayloadNonce" BYTEA,
  ADD COLUMN "rawPayloadTag" BYTEA,
  ADD COLUMN "rawPayloadKeyVersion" VARCHAR(100);

DROP INDEX IF EXISTS "webhook_events_deduplicationKey_key";

CREATE UNIQUE INDEX "webhook_events_workspaceId_socialAccountId_deduplicationKey_key"
  ON "webhook_events" ("workspaceId", "socialAccountId", "deduplicationKey")
  NULLS NOT DISTINCT;

ALTER TABLE "webhook_events"
  ADD CONSTRAINT "webhook_events_encrypted_payload_complete_check" CHECK (
    ("rawPayloadCiphertext" IS NULL AND "rawPayloadNonce" IS NULL
      AND "rawPayloadTag" IS NULL AND "rawPayloadKeyVersion" IS NULL)
    OR
    ("rawPayloadCiphertext" IS NOT NULL AND "rawPayloadNonce" IS NOT NULL
      AND "rawPayloadTag" IS NOT NULL AND "rawPayloadKeyVersion" IS NOT NULL)
  );

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socialman_webhook') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM socialman_webhook;
    GRANT SELECT ON "platforms", "social_accounts" TO socialman_webhook;
    GRANT SELECT, INSERT ON "webhook_events" TO socialman_webhook;
    GRANT SELECT, INSERT ON "outbox_events" TO socialman_webhook;
    GRANT SELECT, INSERT, UPDATE ON "sync_cursors" TO socialman_webhook;
    GRANT SELECT ON "workspaces" TO socialman_webhook;
    GRANT USAGE ON TYPE "AccountStatus", "WebhookProcessingStatus", "OutboxStatus"
      TO socialman_webhook;
  END IF;
END $$;
