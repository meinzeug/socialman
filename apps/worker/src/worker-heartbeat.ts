import type { Pool } from "pg";

export interface WorkerHeartbeatOptions {
  readonly instanceId: string;
  readonly service: string;
  readonly hostname: string;
  readonly processId: number;
  readonly version: string;
}

export class WorkerHeartbeat {
  private registered = false;

  public constructor(
    private readonly database: Pool,
    private readonly options: WorkerHeartbeatOptions,
  ) {}

  public async touch(): Promise<void> {
    await this.database.query(
      `
        INSERT INTO "worker_heartbeats" (
          "instanceId", "service", "hostname", "processId", "version",
          "startedAt", "lastSeenAt", "metadata"
        ) VALUES ($1, $2, $3, $4, $5, NOW(), NOW(), '{}'::jsonb)
        ON CONFLICT ("instanceId") DO UPDATE SET
          "lastSeenAt" = NOW(), "version" = EXCLUDED."version"
      `,
      [
        this.options.instanceId,
        this.options.service,
        this.options.hostname,
        this.options.processId,
        this.options.version,
      ],
    );
    if (!this.registered) {
      await this.database.query(
        `DELETE FROM "worker_heartbeats" WHERE "lastSeenAt" < NOW() - INTERVAL '7 days'`,
      );
      this.registered = true;
    }
  }

  public async stop(): Promise<void> {
    await this.database.query(
      `DELETE FROM "worker_heartbeats" WHERE "instanceId" = $1`,
      [this.options.instanceId],
    );
  }
}
