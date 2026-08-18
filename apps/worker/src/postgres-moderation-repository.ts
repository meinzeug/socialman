import { randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import type { CommentMutationResult } from "@social-man/platform-core";

import type {
  ModerationFailure,
  ModerationLease,
  ModerationRepository,
} from "./moderation-processor.js";

interface ModerationRow extends QueryResultRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly commentId: string;
  readonly socialAccountId: string;
  readonly platform: string;
  readonly platformCommentId: string;
  readonly action: string;
  readonly requestedPayload: unknown;
  readonly idempotencyKey: string;
  readonly stateVersion: number;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
}

function action(value: string): ModerationLease["action"] {
  switch (value) {
    case "REPLY":
    case "HIDE":
    case "UNHIDE":
    case "DELETE":
      return value;
    default:
      throw new Error(
        "Database returned an unsupported external moderation action",
      );
  }
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Readonly<Record<string, unknown>>;
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction error.
  }
}

export class PostgresModerationRepository implements ModerationRepository {
  public constructor(private readonly database: Pool) {}

  public async claimDueActions(
    workerId: string,
    limit: number,
    staleAfterMs: number,
  ): Promise<readonly ModerationLease[]> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const claimed = await client.query<
        { readonly id: string } & QueryResultRow
      >(
        `
          WITH candidates AS (
            SELECT moderation."id"
            FROM "moderation_actions" AS moderation
            WHERE moderation."action" IN ('REPLY', 'HIDE', 'UNHIDE', 'DELETE')
              AND (
                moderation."status" = 'APPROVED'
                OR (
                  moderation."status" = 'EXECUTING'
                  AND moderation."executionStartedAt" < NOW() - ($2::integer * INTERVAL '1 millisecond')
                )
              )
              AND COALESCE(moderation."nextAttemptAt", moderation."createdAt") <= NOW()
              AND moderation."attemptCount" < moderation."maxAttempts"
            ORDER BY COALESCE(moderation."nextAttemptAt", moderation."createdAt") ASC, moderation."id" ASC
            FOR UPDATE SKIP LOCKED
            LIMIT $1
          )
          UPDATE "moderation_actions" AS moderation
          SET "status" = 'EXECUTING',
            "stateVersion" = moderation."stateVersion" + 1,
            "attemptCount" = moderation."attemptCount" + 1,
            "executionStartedAt" = NOW(),
            "lastErrorCategory" = NULL,
            "lastErrorMessage" = NULL,
            "updatedAt" = NOW()
          FROM candidates
          WHERE moderation."id" = candidates."id"
          RETURNING moderation."id"::text AS "id"
        `,
        [limit, staleAfterMs],
      );
      if (claimed.rows.length === 0) {
        await client.query("COMMIT");
        return [];
      }
      const rows = await client.query<ModerationRow>(
        `
          SELECT moderation."id"::text AS "id", moderation."workspaceId"::text AS "workspaceId",
            moderation."commentId"::text AS "commentId",
            comment."socialAccountId"::text AS "socialAccountId", platform."slug" AS "platform",
            comment."platformCommentId", moderation."action"::text AS "action",
            moderation."requestedPayload", moderation."idempotencyKey",
            moderation."stateVersion", moderation."attemptCount" AS "attemptNumber",
            moderation."maxAttempts"
          FROM "moderation_actions" AS moderation
          INNER JOIN "comments" AS comment ON comment."id" = moderation."commentId"
          INNER JOIN "social_accounts" AS account ON account."id" = comment."socialAccountId"
          INNER JOIN "platforms" AS platform ON platform."id" = account."platformId"
          WHERE moderation."id" = ANY($1::uuid[])
          ORDER BY moderation."id" ASC
        `,
        [claimed.rows.map((row) => row.id)],
      );
      await client.query("COMMIT");
      return rows.rows.map((row) => ({
        id: row.id,
        workspaceId: row.workspaceId,
        commentId: row.commentId,
        socialAccountId: row.socialAccountId,
        platform: row.platform,
        platformCommentId: row.platformCommentId,
        action: action(row.action),
        requestedPayload: record(row.requestedPayload),
        idempotencyKey: row.idempotencyKey,
        stateVersion: row.stateVersion,
        attemptNumber: row.attemptNumber,
        maxAttempts: row.maxAttempts,
      }));
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async completeAction(
    lease: ModerationLease,
    result: CommentMutationResult,
  ): Promise<boolean> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const completed = await client.query(
        `
          UPDATE "moderation_actions"
          SET "status" = 'COMPLETED', "providerRequestId" = $4,
            "providerResult" = $5::jsonb, "reversible" = $6,
            "nextAttemptAt" = NULL, "executionStartedAt" = NULL,
            "lastErrorCategory" = NULL, "lastErrorMessage" = NULL,
            "completedAt" = NOW(), "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
            AND "stateVersion" = $3 AND "status" = 'EXECUTING'
        `,
        [
          lease.id,
          lease.workspaceId,
          lease.stateVersion,
          result.providerRequestId,
          JSON.stringify({
            platformCommentId: result.platformCommentId,
            providerState: result.providerState,
            raw: result.raw,
          }),
          result.reversible,
        ],
      );
      if (completed.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        `
          UPDATE "comments"
          SET "status" = CASE
              WHEN $2 = 'HIDE' THEN 'HIDDEN'::"CommentStatus"
              WHEN $2 = 'DELETE' THEN 'DELETED'::"CommentStatus"
              WHEN $2 = 'UNHIDE' THEN 'VISIBLE'::"CommentStatus"
              ELSE "status"
            END,
            "providerState" = $3,
            "answeredAt" = CASE WHEN $2 = 'REPLY' THEN NOW() ELSE "answeredAt" END,
            "providerNeedsReview" = false, "aiNeedsReview" = false,
            "ruleNeedsReview" = false, "manuallyFlagged" = false,
            "needsReview" = false,
            "updatedAt" = NOW()
          WHERE "id" = $1::uuid
        `,
        [lease.commentId, lease.action, result.providerState],
      );
      await client.query(
        `
          INSERT INTO "audit_logs" (
            "id", "workspaceId", "actorType", "action", "resourceType", "resourceId",
            "correlationId", "reason", "metadata"
          ) VALUES ($1::uuid, $2::uuid, 'SYSTEM', $3, 'comment', $4::uuid, $5, $6, $7::jsonb)
        `,
        [
          randomUUID(),
          lease.workspaceId,
          `comment.${lease.action.toLowerCase()}.completed`,
          lease.commentId,
          lease.id,
          "Approved moderation action executed by platform adapter",
          JSON.stringify({
            moderationActionId: lease.id,
            providerRequestId: result.providerRequestId,
            reversible: result.reversible,
          }),
        ],
      );
      await client.query(
        `
          INSERT INTO "outbox_events" (
            "id", "workspaceId", "name", "schemaVersion", "aggregateType", "aggregateId",
            "correlationId", "payload"
          ) VALUES ($1::uuid, $2::uuid, 'moderation.completed', 1, 'moderation_action', $3::uuid, $4, $5::jsonb)
        `,
        [
          randomUUID(),
          lease.workspaceId,
          lease.id,
          lease.id,
          JSON.stringify({
            moderationActionId: lease.id,
            commentId: lease.commentId,
            action: lease.action,
          }),
        ],
      );
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async failAction(
    lease: ModerationLease,
    failure: ModerationFailure,
  ): Promise<boolean> {
    const updated = await this.database.query(
      `
        UPDATE "moderation_actions"
        SET "status" = $4::"ModerationActionStatus", "nextAttemptAt" = $5,
          "executionStartedAt" = NULL, "lastErrorCategory" = $6,
          "lastErrorMessage" = $7, "completedAt" = CASE WHEN $4 = 'FAILED' THEN NOW() ELSE NULL END,
          "updatedAt" = NOW()
        WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
          AND "stateVersion" = $3 AND "status" = 'EXECUTING'
      `,
      [
        lease.id,
        lease.workspaceId,
        lease.stateVersion,
        failure.status,
        failure.nextAttemptAt,
        failure.category,
        failure.safeMessage,
      ],
    );
    return updated.rowCount === 1;
  }

  public async deferForRateLimit(
    lease: ModerationLease,
    resetAt: Date,
  ): Promise<boolean> {
    const updated = await this.database.query(
      `
        UPDATE "moderation_actions"
        SET "status" = 'APPROVED', "nextAttemptAt" = $4,
          "executionStartedAt" = NULL, "attemptCount" = "attemptCount" - 1,
          "lastErrorCategory" = 'RATE_LIMIT',
          "lastErrorMessage" = 'Provider quota preflight deferred',
          "updatedAt" = NOW()
        WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
          AND "stateVersion" = $3 AND "status" = 'EXECUTING'
          AND "attemptCount" = $5 AND "attemptCount" > 0
      `,
      [
        lease.id,
        lease.workspaceId,
        lease.stateVersion,
        resetAt,
        lease.attemptNumber,
      ],
    );
    return updated.rowCount === 1;
  }
}
