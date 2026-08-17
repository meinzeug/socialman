CREATE TYPE "AuthEventType" AS ENUM (
  'LOGIN_SUCCEEDED',
  'LOGIN_FAILED',
  'LOGOUT',
  'SESSION_REVOKED'
);

ALTER TABLE "users" ADD COLUMN "normalizedEmail" VARCHAR(320);
UPDATE "users"
SET "normalizedEmail" = lower(btrim("email"))
WHERE "normalizedEmail" IS NULL;
ALTER TABLE "users" ALTER COLUMN "normalizedEmail" SET NOT NULL;
CREATE UNIQUE INDEX "users_normalizedEmail_key" ON "users"("normalizedEmail");

CREATE TABLE "user_sessions" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "tokenHash" CHAR(64) NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMPTZ(3),
  "revocationReason" VARCHAR(80),
  "createdRequestId" VARCHAR(128) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "user_sessions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "auth_events" (
  "id" UUID NOT NULL,
  "userId" UUID,
  "sessionId" UUID,
  "eventType" "AuthEventType" NOT NULL,
  "success" BOOLEAN NOT NULL,
  "reasonCode" VARCHAR(80),
  "requestId" VARCHAR(128) NOT NULL,
  "ipAddressHash" CHAR(64),
  "userAgentHash" CHAR(64),
  "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "auth_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "user_sessions_tokenHash_key" ON "user_sessions"("tokenHash");
CREATE INDEX "user_sessions_userId_revokedAt_expiresAt_idx"
  ON "user_sessions"("userId", "revokedAt", "expiresAt");
CREATE INDEX "user_sessions_expiresAt_idx" ON "user_sessions"("expiresAt");
CREATE INDEX "auth_events_userId_occurredAt_idx"
  ON "auth_events"("userId", "occurredAt" DESC);
CREATE INDEX "auth_events_eventType_occurredAt_idx"
  ON "auth_events"("eventType", "occurredAt" DESC);
CREATE INDEX "auth_events_sessionId_occurredAt_idx"
  ON "auth_events"("sessionId", "occurredAt" DESC);

ALTER TABLE "user_sessions"
  ADD CONSTRAINT "user_sessions_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "auth_events"
  ADD CONSTRAINT "auth_events_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "auth_events"
  ADD CONSTRAINT "auth_events_sessionId_fkey"
  FOREIGN KEY ("sessionId") REFERENCES "user_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
