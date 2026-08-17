import { type Pool, type QueryResultRow } from "pg";

import type { ClaimedOutboxEvent, OutboxRepository } from "@social-man/queue";

interface ClaimedEventRow extends QueryResultRow {
  readonly id: string;
  readonly name: string;
  readonly attemptCount: number;
}

export class PostgresOutboxRepository implements OutboxRepository {
  public constructor(private readonly database: Pool) {}

  public async claimBatch(
    workerId: string,
    batchSize: number,
    claimTtlMs: number,
  ): Promise<readonly ClaimedOutboxEvent[]> {
    const result = await this.database.query<ClaimedEventRow>(
      `
        WITH candidates AS (
          SELECT "id"
          FROM "outbox_events"
          WHERE "availableAt" <= NOW()
            AND (
              "status" IN ('PENDING', 'FAILED')
              OR (
                "status" = 'CLAIMED'
                AND "claimedAt" < NOW() - ($3::integer * INTERVAL '1 millisecond')
              )
            )
          ORDER BY "availableAt" ASC, "id" ASC
          FOR UPDATE SKIP LOCKED
          LIMIT $1
        )
        UPDATE "outbox_events" AS event
        SET
          "status" = 'CLAIMED',
          "claimedAt" = NOW(),
          "claimedBy" = $2,
          "attemptCount" = event."attemptCount" + 1
        FROM candidates
        WHERE event."id" = candidates."id"
        RETURNING
          event."id"::text AS "id",
          event."name" AS "name",
          event."attemptCount" AS "attemptCount"
      `,
      [batchSize, workerId, claimTtlMs],
    );
    return result.rows;
  }

  public async markPublished(eventId: string, workerId: string): Promise<void> {
    const result = await this.database.query(
      `
        UPDATE "outbox_events"
        SET
          "status" = 'PUBLISHED',
          "publishedAt" = NOW(),
          "claimedAt" = NULL,
          "claimedBy" = NULL,
          "lastError" = NULL
        WHERE "id" = $1::uuid
          AND "status" = 'CLAIMED'
          AND "claimedBy" = $2
      `,
      [eventId, workerId],
    );
    this.assertClaimUpdated(result.rowCount);
  }

  public async markFailed(
    eventId: string,
    workerId: string,
    availableAt: Date,
    safeError: string,
  ): Promise<void> {
    const result = await this.database.query(
      `
        UPDATE "outbox_events"
        SET
          "status" = 'FAILED',
          "availableAt" = $3,
          "claimedAt" = NULL,
          "claimedBy" = NULL,
          "lastError" = $4
        WHERE "id" = $1::uuid
          AND "status" = 'CLAIMED'
          AND "claimedBy" = $2
      `,
      [eventId, workerId, availableAt, safeError],
    );
    this.assertClaimUpdated(result.rowCount);
  }

  public async markDeadLetter(
    eventId: string,
    workerId: string,
    safeError: string,
  ): Promise<void> {
    const result = await this.database.query(
      `
        UPDATE "outbox_events"
        SET
          "status" = 'DEAD_LETTER',
          "claimedAt" = NULL,
          "claimedBy" = NULL,
          "lastError" = $3
        WHERE "id" = $1::uuid
          AND "status" = 'CLAIMED'
          AND "claimedBy" = $2
      `,
      [eventId, workerId, safeError],
    );
    this.assertClaimUpdated(result.rowCount);
  }

  private assertClaimUpdated(rowCount: number | null): void {
    if (rowCount !== 1) {
      throw new Error(
        "Outbox claim was lost before its result could be stored",
      );
    }
  }
}
