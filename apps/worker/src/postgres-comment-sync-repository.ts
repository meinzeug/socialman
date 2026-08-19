import { createHash, randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import type { UnifiedPlatformComment } from "@social-man/platform-core";

import type {
  CommentSyncFailure,
  CommentSyncLease,
  CommentSyncRepository,
} from "./comment-sync-processor.js";

interface SyncRow extends QueryResultRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly socialAccountId: string;
  readonly platform: string;
  readonly claimedBy: string;
  readonly stateVersion: number;
  readonly cursor: string | null;
  readonly highWaterAt: Date | null;
  readonly fullScan: boolean;
  readonly cycleStartedAt: Date;
  readonly failureCount: number;
}

interface AnalysisConfigRow extends QueryResultRow {
  readonly providerConfigId: string;
  readonly providerType: string;
  readonly model: string;
  readonly promptVersionId: string;
  readonly platform: string;
  readonly language: string;
  readonly tone: string;
  readonly doSay: unknown;
  readonly dontSay: unknown;
  readonly systemPrompt: string | null;
  readonly responseExamples: unknown;
}

interface ExistingCommentRow extends QueryResultRow {
  readonly id: string;
  readonly text: string;
  readonly authorName: string;
  readonly providerUpdatedAt: Date | null;
  readonly likeCount: number | null;
  readonly providerState: string | null;
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original database error.
  }
}

function date(value: string | null, field: string): Date | null {
  if (value === null) return null;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    throw new Error(`Adapter returned an invalid ${field}`);
  }
  return parsed;
}

function stringArray(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function commentStatus(providerState: string | null): {
  readonly status: "VISIBLE" | "HELD_FOR_REVIEW" | "REJECTED" | "UNKNOWN";
  readonly needsReview: boolean;
} {
  switch (providerState) {
    case "PUBLISHED":
      return { status: "VISIBLE", needsReview: false };
    case "HELD_FOR_REVIEW":
    case "LIKELY_SPAM":
      return { status: "HELD_FOR_REVIEW", needsReview: true };
    case "REJECTED":
      return { status: "REJECTED", needsReview: false };
    default:
      return { status: "UNKNOWN", needsReview: false };
  }
}

export class PostgresCommentSyncRepository implements CommentSyncRepository {
  public constructor(private readonly database: Pool) {}

  public async claimDue(
    workerId: string,
    limit: number,
    staleAfterMs: number,
    fullResyncAfterMs: number,
  ): Promise<readonly CommentSyncLease[]> {
    const result = await this.database.query<SyncRow>(
      `
        WITH candidates AS (
          SELECT sync."id"
          FROM "sync_cursors" AS sync
          INNER JOIN "social_accounts" AS account ON account."id" = sync."socialAccountId"
          INNER JOIN "account_capabilities" AS capability
            ON capability."socialAccountId" = account."id"
            AND capability."key" = 'COMMENTS_READ' AND capability."available" = true
          WHERE sync."resource" = 'comments'
            AND account."status" IN ('ACTIVE', 'DEGRADED')
            AND COALESCE(sync."nextSyncAt", sync."createdAt") <= NOW()
            AND (
              sync."syncClaimedAt" IS NULL
              OR sync."syncClaimedAt" < NOW() - ($2::integer * INTERVAL '1 millisecond')
            )
          ORDER BY COALESCE(sync."nextSyncAt", sync."createdAt"), sync."id"
          FOR UPDATE OF sync SKIP LOCKED
          LIMIT $1
        ), claimed AS (
          UPDATE "sync_cursors" AS sync
          SET "syncClaimedAt" = NOW(), "syncClaimedBy" = $3,
            "stateVersion" = sync."stateVersion" + 1,
            "cycleStartedAt" = COALESCE(sync."cycleStartedAt", NOW()),
            "updatedAt" = NOW()
          FROM candidates
          WHERE sync."id" = candidates."id"
          RETURNING sync.*
        )
        SELECT claimed."id"::text AS "id", claimed."workspaceId"::text AS "workspaceId",
          claimed."socialAccountId"::text AS "socialAccountId", platform."slug" AS "platform",
          claimed."syncClaimedBy" AS "claimedBy", claimed."stateVersion",
          claimed."cursor", claimed."highWaterAt",
          (claimed."lastFullSyncedAt" IS NULL OR claimed."lastFullSyncedAt" <
            NOW() - ($4::integer * INTERVAL '1 millisecond')) AS "fullScan",
          claimed."cycleStartedAt", claimed."failureCount"
        FROM claimed
        INNER JOIN "social_accounts" account ON account."id" = claimed."socialAccountId"
        INNER JOIN "platforms" platform ON platform."id" = account."platformId"
      `,
      [limit, staleAfterMs, workerId, fullResyncAfterMs],
    );
    return result.rows;
  }

  public async completePage(
    lease: CommentSyncLease,
    items: readonly UnifiedPlatformComment[],
    nextCursor: string | null,
    nextCycleAt: Date,
  ): Promise<boolean> {
    if (nextCursor !== null && Buffer.byteLength(nextCursor, "utf8") > 32_768) {
      throw new Error("Adapter comment cursor exceeded storage limit");
    }
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const owned = await client.query(
        `SELECT 1 FROM "sync_cursors" WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
          AND "stateVersion" = $3 AND "syncClaimedBy" = $4 FOR UPDATE`,
        [lease.id, lease.workspaceId, lease.stateVersion, lease.claimedBy],
      );
      if (owned.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      const analysisConfig = await this.analysisConfig(client, lease);
      for (const item of items) {
        await this.upsertComment(client, lease, item, analysisConfig);
      }
      const completedCycle = nextCursor === null;
      const updated = await client.query(
        `
          UPDATE "sync_cursors"
          SET "cursor" = $4, "lastSyncedAt" = NOW(),
            "highWaterAt" = CASE WHEN $4::text IS NULL THEN "cycleStartedAt" ELSE "highWaterAt" END,
            "lastFullSyncedAt" = CASE
              WHEN $4::text IS NULL AND $7::boolean THEN NOW()
              ELSE "lastFullSyncedAt" END,
            "cycleStartedAt" = CASE WHEN $4::text IS NULL THEN NULL ELSE "cycleStartedAt" END,
            "nextSyncAt" = CASE WHEN $4::text IS NULL THEN $5 ELSE NOW() END,
            "failureCount" = 0, "lastError" = NULL,
            "syncClaimedAt" = NULL, "syncClaimedBy" = NULL, "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid AND "stateVersion" = $3
            AND "syncClaimedBy" = $6
        `,
        [
          lease.id,
          lease.workspaceId,
          lease.stateVersion,
          nextCursor,
          nextCycleAt,
          lease.claimedBy,
          lease.fullScan,
        ],
      );
      if (updated.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        `UPDATE "social_accounts" SET "lastSyncedAt" = NOW(), "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid`,
        [lease.socialAccountId, lease.workspaceId],
      );
      if (completedCycle) {
        await this.insertEvent(
          client,
          lease,
          "comment.sync_completed",
          "sync_cursor",
          lease.id,
          {
            syncCursorId: lease.id,
            cycleStartedAt: lease.cycleStartedAt.toISOString(),
          },
        );
      }
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async fail(
    lease: CommentSyncLease,
    failure: CommentSyncFailure,
  ): Promise<boolean> {
    const result = await this.database.query(
      `
        UPDATE "sync_cursors"
        SET "failureCount" = "failureCount" + 1, "lastError" = $4,
          "nextSyncAt" = $5, "syncClaimedAt" = NULL, "syncClaimedBy" = NULL,
          "updatedAt" = NOW()
        WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid AND "stateVersion" = $3
          AND "syncClaimedBy" = $6
      `,
      [
        lease.id,
        lease.workspaceId,
        lease.stateVersion,
        `${failure.category}: ${failure.safeMessage}`.slice(0, 500),
        failure.nextSyncAt,
        lease.claimedBy,
      ],
    );
    return result.rowCount === 1;
  }

  public async deferForRateLimit(
    lease: CommentSyncLease,
    resetAt: Date,
  ): Promise<boolean> {
    const result = await this.database.query(
      `
        UPDATE "sync_cursors"
        SET "nextSyncAt" = $4, "lastError" = 'RATE_LIMIT: quota preflight deferred',
          "syncClaimedAt" = NULL, "syncClaimedBy" = NULL, "updatedAt" = NOW()
        WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid AND "stateVersion" = $3
          AND "syncClaimedBy" = $5
      `,
      [
        lease.id,
        lease.workspaceId,
        lease.stateVersion,
        resetAt,
        lease.claimedBy,
      ],
    );
    return result.rowCount === 1;
  }

  private async analysisConfig(
    client: PoolClient,
    lease: CommentSyncLease,
  ): Promise<AnalysisConfigRow | undefined> {
    const result = await client.query<AnalysisConfigRow>(
      `
        SELECT config."id"::text AS "providerConfigId", config."providerType",
          config."model", prompt."id"::text AS "promptVersionId",
          platform."slug" AS "platform", brand."language", brand."tone",
          brand."doSay", brand."dontSay", brand."systemPrompt",
          brand."responseExamples"
        FROM "social_accounts" account
        INNER JOIN "platforms" platform ON platform."id" = account."platformId"
        INNER JOIN "brands" brand ON brand."id" = account."brandId"
        CROSS JOIN LATERAL (
          SELECT * FROM "ai_provider_configs" config
          WHERE config."workspaceId" = account."workspaceId" AND config."enabled" = true
          ORDER BY config."createdAt", config."id" LIMIT 1
        ) config
        CROSS JOIN LATERAL (
          SELECT * FROM "ai_prompt_versions" prompt
          WHERE prompt."taskType" = 'COMMENT_ANALYSIS'
          ORDER BY prompt."createdAt" DESC, prompt."id" DESC LIMIT 1
        ) prompt
        WHERE account."id" = $1::uuid AND account."workspaceId" = $2::uuid
      `,
      [lease.socialAccountId, lease.workspaceId],
    );
    return result.rows[0];
  }

  private async upsertComment(
    client: PoolClient,
    lease: CommentSyncLease,
    item: UnifiedPlatformComment,
    analysisConfig: AnalysisConfigRow | undefined,
  ): Promise<void> {
    const publishedAt = date(item.publishedAt, "publishedAt");
    if (publishedAt === null)
      throw new Error("Comment publication time is missing");
    const providerUpdatedAt = date(item.updatedAt, "updatedAt");
    const platformPostRecord =
      item.platformPostId === null
        ? undefined
        : (
            await client.query<{ readonly id: string } & QueryResultRow>(
              `SELECT "id"::text FROM "platform_posts" WHERE "socialAccountId" = $1::uuid AND "platformPostId" = $2`,
              [lease.socialAccountId, item.platformPostId],
            )
          ).rows[0];
    let threadId: string | null = null;
    if (item.platformThreadId !== null) {
      const thread = await client.query<
        { readonly id: string } & QueryResultRow
      >(
        `
          INSERT INTO "comment_threads" (
            "id", "workspaceId", "socialAccountId", "platformPostRecordId",
            "platformThreadId", "lastActivityAt", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, NOW())
          ON CONFLICT ("socialAccountId", "platformThreadId") DO UPDATE SET
            "platformPostRecordId" = COALESCE(
              "comment_threads"."platformPostRecordId", EXCLUDED."platformPostRecordId"
            ),
            "lastActivityAt" = GREATEST(
              "comment_threads"."lastActivityAt", EXCLUDED."lastActivityAt"
            ), "updatedAt" = NOW()
          RETURNING "id"::text
        `,
        [
          randomUUID(),
          lease.workspaceId,
          lease.socialAccountId,
          platformPostRecord?.id ?? null,
          item.platformThreadId,
          providerUpdatedAt ?? publishedAt,
        ],
      );
      threadId = thread.rows[0]?.id ?? null;
    }
    const parent =
      item.parentPlatformCommentId === null
        ? undefined
        : (
            await client.query<{ readonly id: string } & QueryResultRow>(
              `SELECT "id"::text FROM "comments" WHERE "socialAccountId" = $1::uuid AND "platformCommentId" = $2`,
              [lease.socialAccountId, item.parentPlatformCommentId],
            )
          ).rows[0];
    const existing = await client.query<ExistingCommentRow>(
      `SELECT "id"::text, "text", "authorName", "providerUpdatedAt", "likeCount", "providerState"
        FROM "comments" WHERE "socialAccountId" = $1::uuid AND "platformCommentId" = $2`,
      [lease.socialAccountId, item.platformCommentId],
    );
    const previous = existing.rows[0];
    const state = commentStatus(item.providerState);
    const commentId = previous?.id ?? randomUUID();
    await client.query(
      `
        INSERT INTO "comments" (
          "id", "workspaceId", "socialAccountId", "platformPostRecordId",
          "commentThreadId", "parentCommentId", "platformCommentId",
          "interactionType", "authorPlatformId", "authorName", "text",
          "publishedAt", "providerUpdatedAt", "likeCount", "status",
          "providerState", "providerNeedsReview", "needsReview",
          "rawPlatformPayload", "updatedAt"
        ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid,
          $7, $8::"InteractionType", $9, $10, $11, $12, $13, $14,
          $15::"CommentStatus", $16, $17, $17, $18::jsonb, NOW())
        ON CONFLICT ("socialAccountId", "platformCommentId") DO UPDATE SET
          "platformPostRecordId" = COALESCE(
            "comments"."platformPostRecordId", EXCLUDED."platformPostRecordId"
          ),
          "commentThreadId" = COALESCE("comments"."commentThreadId", EXCLUDED."commentThreadId"),
          "parentCommentId" = COALESCE("comments"."parentCommentId", EXCLUDED."parentCommentId"),
          "authorPlatformId" = EXCLUDED."authorPlatformId",
          "authorName" = EXCLUDED."authorName", "text" = EXCLUDED."text",
          "providerUpdatedAt" = EXCLUDED."providerUpdatedAt",
          "likeCount" = EXCLUDED."likeCount", "status" = EXCLUDED."status",
          "providerState" = EXCLUDED."providerState",
          "providerNeedsReview" = EXCLUDED."providerNeedsReview",
          "needsReview" = "comments"."manuallyFlagged"
            OR "comments"."aiNeedsReview" OR "comments"."ruleNeedsReview"
            OR EXCLUDED."providerNeedsReview",
          "rawPlatformPayload" = EXCLUDED."rawPlatformPayload",
          "payloadVersion" = CASE WHEN
            ("comments"."text", "comments"."authorName", "comments"."providerUpdatedAt",
              "comments"."likeCount", "comments"."providerState")
            IS DISTINCT FROM
            (EXCLUDED."text", EXCLUDED."authorName", EXCLUDED."providerUpdatedAt",
              EXCLUDED."likeCount", EXCLUDED."providerState")
            THEN "comments"."payloadVersion" + 1 ELSE "comments"."payloadVersion" END,
          "updatedAt" = NOW()
      `,
      [
        commentId,
        lease.workspaceId,
        lease.socialAccountId,
        platformPostRecord?.id ?? null,
        threadId,
        parent?.id ?? null,
        item.platformCommentId,
        item.interactionType,
        item.authorPlatformId,
        item.authorName,
        item.text,
        publishedAt,
        providerUpdatedAt,
        item.likeCount,
        state.status,
        item.providerState,
        state.needsReview,
        JSON.stringify(item.raw),
      ],
    );
    const changed =
      previous !== undefined &&
      (previous.text !== item.text ||
        previous.authorName !== item.authorName ||
        previous.providerUpdatedAt?.toISOString() !==
          providerUpdatedAt?.toISOString() ||
        previous.likeCount !== item.likeCount ||
        previous.providerState !== item.providerState);
    if (previous === undefined || changed) {
      await this.insertEvent(
        client,
        lease,
        previous === undefined ? "comment.received" : "comment.updated",
        "comment",
        commentId,
        { commentId, socialAccountId: lease.socialAccountId },
      );
    }
    if (previous === undefined && analysisConfig !== undefined) {
      await this.enqueueAnalysis(
        client,
        lease,
        commentId,
        item.authorName,
        item.text,
        analysisConfig,
      );
    }
  }

  private async enqueueAnalysis(
    client: PoolClient,
    lease: CommentSyncLease,
    commentId: string,
    authorName: string,
    text: string,
    config: AnalysisConfigRow,
  ): Promise<void> {
    const inputSnapshot = {
      commentId,
      platform: config.platform,
      authorName,
      commentText: text,
    };
    const brandPolicy = {
      language: config.language,
      tone: config.tone,
      doSay: stringArray(config.doSay),
      dontSay: stringArray(config.dontSay),
      systemPrompt: config.systemPrompt,
      responseExamples: stringArray(config.responseExamples),
    };
    const inputHash = createHash("sha256")
      .update(JSON.stringify({ inputSnapshot, brandPolicy }))
      .digest("hex");
    const analysisId = randomUUID();
    const inserted = await client.query(
      `
        INSERT INTO "ai_analyses" (
          "id", "workspaceId", "commentId", "providerConfigId", "promptVersionId",
          "taskType", "status", "provider", "model", "inputHash",
          "inputSnapshot", "brandPolicy", "updatedAt"
        ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
          'COMMENT_ANALYSIS', 'QUEUED', $6, $7, $8, $9::jsonb, $10::jsonb, NOW())
        ON CONFLICT ("commentId", "taskType", "inputHash", "promptVersionId", "providerConfigId", "model")
        DO NOTHING
      `,
      [
        analysisId,
        lease.workspaceId,
        commentId,
        config.providerConfigId,
        config.promptVersionId,
        config.providerType,
        config.model,
        inputHash,
        JSON.stringify(inputSnapshot),
        JSON.stringify(brandPolicy),
      ],
    );
    if (inserted.rowCount === 1) {
      await this.insertEvent(
        client,
        lease,
        "comment.ai_analysis_requested",
        "ai_analysis",
        analysisId,
        { aiAnalysisId: analysisId, commentId },
      );
    }
  }

  private async insertEvent(
    client: PoolClient,
    lease: CommentSyncLease,
    name: string,
    aggregateType: "comment" | "sync_cursor" | "ai_analysis",
    aggregateId: string,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO "outbox_events" (
          "id", "workspaceId", "name", "schemaVersion", "aggregateType",
          "aggregateId", "correlationId", "payload"
        ) VALUES ($1::uuid, $2::uuid, $3, 1, $4, $5::uuid, $6, $7::jsonb)
      `,
      [
        randomUUID(),
        lease.workspaceId,
        name,
        aggregateType,
        aggregateId,
        lease.id,
        JSON.stringify(payload),
      ],
    );
  }
}
