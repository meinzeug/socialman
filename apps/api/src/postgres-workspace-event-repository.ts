import type { Pool, PoolClient, QueryResultRow } from "pg";

import type {
  WorkspaceEventActor,
  WorkspaceEventBatch,
  WorkspaceEventRepository,
  WorkspaceEventView,
} from "./workspace-event-routes.js";

interface EventRow extends QueryResultRow {
  readonly id: string;
  readonly name: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly occurredAt: Date;
}

function view(row: EventRow): WorkspaceEventView {
  return {
    id: row.id,
    name: row.name,
    aggregateType: row.aggregateType,
    aggregateId: row.aggregateId,
    occurredAt: row.occurredAt.toISOString(),
  };
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original database error.
  }
}

export class PostgresWorkspaceEventRepository implements WorkspaceEventRepository {
  public constructor(private readonly database: Pool) {}

  public async listEvents(
    actor: WorkspaceEventActor,
    after: string | undefined,
    limit: number,
  ): Promise<WorkspaceEventBatch> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [
        actor.userId,
      ]);
      await client.query(
        "SELECT set_config('app.current_workspace_id', $1, true)",
        [actor.workspaceId],
      );

      let resetRequired = false;
      let rows: readonly EventRow[];
      if (after === undefined) {
        const initial = await client.query<EventRow>(
          `
            SELECT recent.* FROM (
              SELECT "id"::text AS "id", "name", "aggregateType",
                "aggregateId"::text AS "aggregateId", "createdAt" AS "occurredAt"
              FROM "outbox_events"
              ORDER BY "createdAt" DESC, "id" DESC
              LIMIT $1
            ) AS recent
            ORDER BY recent."occurredAt" ASC, recent."id" ASC
          `,
          [limit],
        );
        rows = initial.rows;
      } else {
        const cursor = await client.query<{ readonly createdAt: Date }>(
          `SELECT "createdAt" FROM "outbox_events" WHERE "id" = $1::uuid`,
          [after],
        );
        const createdAt = cursor.rows[0]?.createdAt;
        if (createdAt === undefined) {
          resetRequired = true;
          const recent = await client.query<EventRow>(
            `
              SELECT recent.* FROM (
                SELECT "id"::text AS "id", "name", "aggregateType",
                  "aggregateId"::text AS "aggregateId", "createdAt" AS "occurredAt"
                FROM "outbox_events"
                ORDER BY "createdAt" DESC, "id" DESC
                LIMIT $1
              ) AS recent
              ORDER BY recent."occurredAt" ASC, recent."id" ASC
            `,
            [limit],
          );
          rows = recent.rows;
        } else {
          const next = await client.query<EventRow>(
            `
              SELECT "id"::text AS "id", "name", "aggregateType",
                "aggregateId"::text AS "aggregateId", "createdAt" AS "occurredAt"
              FROM "outbox_events"
              WHERE ("createdAt", "id") > ($1::timestamptz, $2::uuid)
              ORDER BY "createdAt" ASC, "id" ASC
              LIMIT $3
            `,
            [createdAt, after, limit],
          );
          rows = next.rows;
        }
      }
      await client.query("COMMIT");
      const events = rows.map(view);
      return {
        events,
        cursor: events.at(-1)?.id ?? after ?? null,
        resetRequired,
      };
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
