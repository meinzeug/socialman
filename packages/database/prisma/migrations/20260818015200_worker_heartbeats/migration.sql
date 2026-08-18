CREATE TABLE "worker_heartbeats" (
  "instanceId" VARCHAR(200) NOT NULL,
  "service" VARCHAR(80) NOT NULL,
  "hostname" VARCHAR(255) NOT NULL,
  "processId" INTEGER NOT NULL,
  "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "version" VARCHAR(80) NOT NULL,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  CONSTRAINT "worker_heartbeats_pkey" PRIMARY KEY ("instanceId"),
  CONSTRAINT "worker_heartbeats_process_check" CHECK ("processId" > 0)
);

CREATE INDEX "worker_heartbeats_service_lastSeenAt_idx"
  ON "worker_heartbeats"("service", "lastSeenAt" DESC);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socialman_app') THEN
    REVOKE ALL ON "worker_heartbeats" FROM socialman_app;
    GRANT SELECT ON "worker_heartbeats" TO socialman_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socialman_worker') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "worker_heartbeats" TO socialman_worker;
  END IF;
END $$;
