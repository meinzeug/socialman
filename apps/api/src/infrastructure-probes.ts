import { Redis } from "ioredis";
import { Pool } from "pg";

import type { ApiServerConfig } from "@social-man/config";

import type { ReadinessProbe } from "./readiness.js";

export interface InfrastructureProbes {
  readonly database: Pool;
  readonly probes: readonly ReadinessProbe[];
  close(): Promise<void>;
}

export function createInfrastructureProbes(
  config: ApiServerConfig,
): InfrastructureProbes {
  const postgres = new Pool({
    application_name: "social-man-api",
    connectionString: config.DATABASE_URL,
    connectionTimeoutMillis: config.READINESS_TIMEOUT_MS,
    idleTimeoutMillis: 10_000,
    max: 4,
    statement_timeout: config.READINESS_TIMEOUT_MS,
  });

  const probes: readonly ReadinessProbe[] = [
    {
      name: "database",
      critical: true,
      check: async () => {
        await postgres.query("SELECT 1");
      },
    },
    {
      name: "redis",
      critical: true,
      check: async () => {
        const redis = new Redis(config.REDIS_URL, {
          connectTimeout: config.READINESS_TIMEOUT_MS,
          enableOfflineQueue: false,
          lazyConnect: true,
          maxRetriesPerRequest: 0,
          retryStrategy: () => null,
        });
        redis.on("error", () => {
          // The readiness response intentionally exposes only UP/DOWN. Connection
          // messages may contain credentials and are never forwarded to application logs.
        });
        try {
          await redis.connect();
          await redis.ping();
        } finally {
          redis.disconnect(false);
        }
      },
    },
    {
      name: "storage",
      critical: true,
      check: async (signal) => {
        const response = await fetch(config.S3_HEALTH_URL, {
          method: "GET",
          redirect: "error",
          signal,
        });
        if (!response.ok) {
          throw new Error("Storage readiness endpoint is unavailable");
        }
        await response.body?.cancel();
      },
    },
    {
      name: "workers",
      critical: false,
      check: async () => {
        const staleAfterMs = Math.max(
          30_000,
          config.OUTBOX_POLL_INTERVAL_MS * 4,
        );
        const result = await postgres.query(
          `
            SELECT 1 FROM "worker_heartbeats"
            WHERE "service" = 'main'
              AND "lastSeenAt" >= NOW() - ($1::integer * INTERVAL '1 millisecond')
            LIMIT 1
          `,
          [staleAfterMs],
        );
        if (result.rowCount !== 1) {
          throw new Error("No current worker heartbeat");
        }
      },
    },
  ];

  return {
    database: postgres,
    probes,
    close: async () => {
      await postgres.end();
    },
  };
}
