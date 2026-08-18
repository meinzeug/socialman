import { randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import type { PublishResult } from "@social-man/platform-core";
import type { EncryptedSecret } from "@social-man/oauth-core";

import type {
  PublishingFailure,
  PublishingRepository,
  PublishingTargetLease,
} from "./publishing-processor.js";

interface ClaimedTargetRow extends QueryResultRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly socialAccountId: string;
  readonly platform: string;
  readonly stateVersion: number;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
  readonly idempotencyKey: string;
  readonly correlationId: string;
  readonly kind: string;
  readonly title: string | null;
  readonly text: string;
  readonly platformFields: unknown;
  readonly mediaAssetId: string | null;
  readonly mediaStorageKey: string | null;
  readonly mediaMimeType: string | null;
  readonly mediaSha256: string | null;
  readonly mediaSizeBytes: string | null;
  readonly mediaWidth: number | null;
  readonly mediaHeight: number | null;
  readonly mediaDurationMs: number | null;
  readonly requestedThumbnailMediaId: string | null;
  readonly thumbnailAssetId: string | null;
  readonly thumbnailStorageKey: string | null;
  readonly thumbnailMimeType: string | null;
  readonly thumbnailSha256: string | null;
  readonly thumbnailSizeBytes: string | null;
  readonly thumbnailWidth: number | null;
  readonly thumbnailHeight: number | null;
  readonly providerStateCiphertext: Buffer | null;
  readonly providerStateNonce: Buffer | null;
  readonly providerStateTag: Buffer | null;
  readonly providerStateKeyVersion: string | null;
}

interface AggregateRow extends QueryResultRow {
  readonly publishingJobId: string;
  readonly total: string;
  readonly published: string;
  readonly failed: string;
  readonly cancelled: string;
  readonly retrying: string;
}

function parseKind(value: string): PublishingTargetLease["kind"] {
  switch (value) {
    case "TEXT":
    case "IMAGE":
    case "VIDEO":
    case "SHORT":
    case "STORY":
      return value;
    default:
      throw new Error("Database returned an unknown content kind");
  }
}

function parseRecord(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Database returned invalid platform fields");
  }
  return value as Readonly<Record<string, unknown>>;
}

function integer(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error("Database returned an invalid aggregate count");
  }
  return parsed;
}

function media(row: ClaimedTargetRow): PublishingTargetLease["media"] {
  if (row.mediaAssetId === null) return [];
  if (
    row.mediaStorageKey === null ||
    row.mediaMimeType === null ||
    row.mediaSha256 === null ||
    row.mediaSizeBytes === null
  ) {
    throw new Error("Ready media is missing required publishing metadata");
  }
  return [
    {
      mediaAssetId: row.mediaAssetId,
      storageKey: row.mediaStorageKey,
      mimeType: row.mediaMimeType,
      sha256: row.mediaSha256,
      sizeBytes: integer(row.mediaSizeBytes),
      width: row.mediaWidth,
      height: row.mediaHeight,
      durationSeconds:
        row.mediaDurationMs === null ? null : row.mediaDurationMs / 1_000,
    },
  ];
}

function thumbnail(row: ClaimedTargetRow): PublishingTargetLease["thumbnail"] {
  if (row.requestedThumbnailMediaId === null) return null;
  if (
    row.thumbnailAssetId === null ||
    row.thumbnailStorageKey === null ||
    row.thumbnailMimeType === null ||
    row.thumbnailSha256 === null ||
    row.thumbnailSizeBytes === null
  ) {
    throw new Error("Ready thumbnail is missing required publishing metadata");
  }
  return {
    mediaAssetId: row.thumbnailAssetId,
    storageKey: row.thumbnailStorageKey,
    mimeType: row.thumbnailMimeType,
    sha256: row.thumbnailSha256,
    sizeBytes: integer(row.thumbnailSizeBytes),
    width: row.thumbnailWidth,
    height: row.thumbnailHeight,
    durationSeconds: null,
  };
}

function providerOperationState(row: ClaimedTargetRow): EncryptedSecret | null {
  const values = [
    row.providerStateCiphertext,
    row.providerStateNonce,
    row.providerStateTag,
    row.providerStateKeyVersion,
  ];
  if (values.every((value) => value === null)) return null;
  if (values.some((value) => value === null)) {
    throw new Error("Publishing provider checkpoint is incomplete");
  }
  return {
    ciphertext: new Uint8Array(row.providerStateCiphertext ?? []),
    nonce: new Uint8Array(row.providerStateNonce ?? []),
    tag: new Uint8Array(row.providerStateTag ?? []),
    keyVersion: row.providerStateKeyVersion ?? "",
  };
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction error.
  }
}

export class PostgresPublishingRepository implements PublishingRepository {
  public constructor(private readonly database: Pool) {}

  public async claimDueTargets(
    workerId: string,
    limit: number,
    staleAfterMs: number,
  ): Promise<readonly PublishingTargetLease[]> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const claimed = await client.query<
        { readonly id: string } & QueryResultRow
      >(
        `
          WITH candidates AS (
            SELECT target."id"
            FROM "publishing_targets" AS target
            WHERE (
              target."status" IN ('QUEUED', 'RETRYING', 'RECONCILING', 'WAITING_RATE_LIMIT')
              OR (
                target."status" IN ('PROCESSING', 'UPLOADING')
                AND target."updatedAt" < NOW() - ($2::integer * INTERVAL '1 millisecond')
              )
            )
              AND COALESCE(target."nextAttemptAt", target."scheduledAt", target."createdAt") <= NOW()
              AND target."attemptCount" < target."maxAttempts"
              AND EXISTS (
                SELECT 1
                FROM "content_variants" AS candidate_variant
                INNER JOIN "content_items" AS candidate_item
                  ON candidate_item."id" = candidate_variant."contentItemId"
                INNER JOIN "social_accounts" AS candidate_account
                  ON candidate_account."id" = target."socialAccountId"
                INNER JOIN "platforms" AS candidate_platform
                  ON candidate_platform."id" = candidate_account."platformId"
                WHERE candidate_variant."id" = target."contentVariantId"
                  AND (
                    candidate_item."sourceMediaId" IS NULL
                    OR EXISTS (
                      SELECT 1
                      FROM "media_assets" AS ready_asset
                      INNER JOIN "media_variants" AS ready_media
                        ON ready_media."mediaAssetId" = ready_asset."id"
                      WHERE ready_asset."id" = candidate_item."sourceMediaId"
                        AND ready_asset."state" = 'READY'
                        AND ready_media."variantKey" = CASE
                          WHEN candidate_variant."kind" IN ('VIDEO', 'SHORT', 'STORY')
                            AND candidate_platform."slug" = 'youtube'
                            THEN 'youtube-video-v1'
                          WHEN candidate_variant."kind" IN ('VIDEO', 'SHORT', 'STORY')
                            AND candidate_platform."slug" IN ('facebook', 'instagram')
                            THEN 'meta-video-v1'
                          WHEN candidate_variant."kind" = 'IMAGE'
                            AND candidate_platform."slug" = 'instagram'
                            THEN 'instagram-feed-jpeg-v1'
                          ELSE 'original'
                        END
                        AND ready_media."state" = 'READY'
                    )
                  )
              )
            ORDER BY COALESCE(target."nextAttemptAt", target."scheduledAt", target."createdAt") ASC, target."id" ASC
            FOR UPDATE SKIP LOCKED
            LIMIT $1
          )
          UPDATE "publishing_targets" AS target
          SET
            "status" = 'PROCESSING',
            "stateVersion" = target."stateVersion" + 1,
            "attemptCount" = target."attemptCount" + 1,
            "updatedAt" = NOW()
          FROM candidates
          WHERE target."id" = candidates."id"
          RETURNING target."id"::text AS "id"
        `,
        [limit, staleAfterMs],
      );
      if (claimed.rows.length === 0) {
        await client.query("COMMIT");
        return [];
      }
      const targetIds = claimed.rows.map((row) => row.id);
      const targets = await client.query<ClaimedTargetRow>(
        `
          SELECT
            target."id"::text AS "id",
            target."workspaceId"::text AS "workspaceId",
            target."socialAccountId"::text AS "socialAccountId",
            platform."slug" AS "platform",
            target."stateVersion",
            target."attemptCount" AS "attemptNumber",
            target."maxAttempts",
            target."idempotencyKey",
            job."correlationId",
            variant."kind"::text AS "kind",
            variant."title",
            variant."text",
            variant."platformFields",
            asset."id"::text AS "mediaAssetId",
            media."storageKey" AS "mediaStorageKey",
            media."mimeType" AS "mediaMimeType",
            media."sha256" AS "mediaSha256",
            media."sizeBytes"::text AS "mediaSizeBytes",
            media."width" AS "mediaWidth",
            media."height" AS "mediaHeight",
            media."durationMs" AS "mediaDurationMs",
            variant."thumbnailMediaId"::text AS "requestedThumbnailMediaId",
            thumbnail_asset."id"::text AS "thumbnailAssetId",
            thumbnail."storageKey" AS "thumbnailStorageKey",
            thumbnail."mimeType" AS "thumbnailMimeType",
            thumbnail."sha256" AS "thumbnailSha256",
            thumbnail."sizeBytes"::text AS "thumbnailSizeBytes",
            thumbnail."width" AS "thumbnailWidth",
            thumbnail."height" AS "thumbnailHeight",
            target."providerStateCiphertext", target."providerStateNonce",
            target."providerStateTag", target."providerStateKeyVersion"
          FROM "publishing_targets" AS target
          INNER JOIN "publishing_jobs" AS job ON job."id" = target."publishingJobId"
          INNER JOIN "content_variants" AS variant ON variant."id" = target."contentVariantId"
          INNER JOIN "content_items" AS item ON item."id" = variant."contentItemId"
          INNER JOIN "social_accounts" AS account ON account."id" = target."socialAccountId"
          INNER JOIN "platforms" AS platform ON platform."id" = account."platformId"
          LEFT JOIN "media_assets" AS asset ON asset."id" = item."sourceMediaId" AND asset."state" = 'READY'
          LEFT JOIN "media_variants" AS media ON media."mediaAssetId" = asset."id"
            AND media."variantKey" = CASE
              WHEN variant."kind" IN ('VIDEO', 'SHORT', 'STORY')
                AND platform."slug" = 'youtube'
                THEN 'youtube-video-v1'
              WHEN variant."kind" IN ('VIDEO', 'SHORT', 'STORY')
                AND platform."slug" IN ('facebook', 'instagram')
                THEN 'meta-video-v1'
              WHEN variant."kind" = 'IMAGE' AND platform."slug" = 'instagram'
                THEN 'instagram-feed-jpeg-v1'
              ELSE 'original'
            END
            AND media."state" = 'READY'
          LEFT JOIN "media_assets" AS thumbnail_asset
            ON thumbnail_asset."id" = variant."thumbnailMediaId"
            AND thumbnail_asset."state" = 'READY'
          LEFT JOIN "media_variants" AS thumbnail
            ON thumbnail."mediaAssetId" = thumbnail_asset."id"
            AND thumbnail."variantKey" = 'original' AND thumbnail."state" = 'READY'
          WHERE target."id" = ANY($1::uuid[])
          ORDER BY target."id" ASC
        `,
        [targetIds],
      );
      for (const target of targets.rows) {
        await client.query(
          `
            INSERT INTO "publishing_attempts" (
              "id", "workspaceId", "publishingTargetId", "attemptNumber", "status",
              "startedAt", "redactedMetadata"
            ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'STARTED', NOW(), $5::jsonb)
            ON CONFLICT ("publishingTargetId", "attemptNumber") DO NOTHING
          `,
          [
            randomUUID(),
            target.workspaceId,
            target.id,
            target.attemptNumber,
            JSON.stringify({ workerId }),
          ],
        );
        await client.query(
          `UPDATE "publishing_jobs" SET "status" = 'PROCESSING', "updatedAt" = NOW() WHERE "id" = (SELECT "publishingJobId" FROM "publishing_targets" WHERE "id" = $1::uuid) AND "status" NOT IN ('PUBLISHED', 'CANCELLED')`,
          [target.id],
        );
      }
      await client.query("COMMIT");
      return targets.rows.map((target) => ({
        id: target.id,
        workspaceId: target.workspaceId,
        socialAccountId: target.socialAccountId,
        platform: target.platform,
        stateVersion: target.stateVersion,
        attemptNumber: target.attemptNumber,
        maxAttempts: target.maxAttempts,
        idempotencyKey: target.idempotencyKey,
        correlationId: target.correlationId,
        kind: parseKind(target.kind),
        title: target.title,
        text: target.text,
        platformFields: parseRecord(target.platformFields),
        media: media(target),
        thumbnail: thumbnail(target),
        providerOperationState: providerOperationState(target),
      }));
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async completePublished(
    target: PublishingTargetLease,
    result: PublishResult,
  ): Promise<boolean> {
    if (result.platformPostId === null) {
      throw new Error(
        "Published result is missing its platform post identifier",
      );
    }
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `
          UPDATE "publishing_targets"
          SET "status" = 'PUBLISHED', "publishedAt" = NOW(), "nextAttemptAt" = NULL,
            "lastErrorCategory" = NULL, "lastErrorMessage" = NULL,
            "providerStateCiphertext" = NULL, "providerStateNonce" = NULL,
            "providerStateTag" = NULL, "providerStateKeyVersion" = NULL,
            "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
            AND "stateVersion" = $3 AND "status" = 'PROCESSING'
        `,
        [target.id, target.workspaceId, target.stateVersion],
      );
      if (updated.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        `
          UPDATE "publishing_attempts"
          SET "status" = 'SUCCEEDED', "completedAt" = NOW(), "providerRequestId" = $3
          WHERE "publishingTargetId" = $1::uuid AND "attemptNumber" = $2 AND "status" = 'STARTED'
        `,
        [target.id, target.attemptNumber, result.providerRequestId],
      );
      await client.query(
        `
          INSERT INTO "platform_posts" (
            "id", "workspaceId", "socialAccountId", "publishingTargetId", "platformPostId",
            "platformUrl", "contentKind", "publishedAt", "rawPayload", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7::"ContentKind", NOW(), $8::jsonb, NOW())
          ON CONFLICT ("workspaceId", "publishingTargetId") DO UPDATE SET
            "platformPostId" = EXCLUDED."platformPostId",
            "platformUrl" = EXCLUDED."platformUrl",
            "rawPayload" = EXCLUDED."rawPayload",
            "updatedAt" = NOW()
        `,
        [
          randomUUID(),
          target.workspaceId,
          target.socialAccountId,
          target.id,
          result.platformPostId,
          result.platformUrl,
          target.kind,
          JSON.stringify(result.raw),
        ],
      );
      const jobStatus = await this.refreshJobStatus(client, target.id);
      if (jobStatus === "PUBLISHED" || jobStatus === "PARTIALLY_PUBLISHED") {
        await this.insertOutcomeEvent(client, target, "publish.completed");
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

  public async completeFailed(
    target: PublishingTargetLease,
    failure: PublishingFailure,
  ): Promise<boolean> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `
          UPDATE "publishing_targets"
          SET "status" = $4::"PublishingTargetStatus", "nextAttemptAt" = $5,
            "lastErrorCategory" = $6, "lastErrorMessage" = $7, "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
            AND "stateVersion" = $3 AND "status" = 'PROCESSING'
        `,
        [
          target.id,
          target.workspaceId,
          target.stateVersion,
          failure.nextStatus,
          failure.nextAttemptAt,
          failure.category,
          failure.safeMessage,
        ],
      );
      if (updated.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        `
          UPDATE "publishing_attempts"
          SET "status" = $3::"PublishingAttemptStatus", "completedAt" = NOW(),
            "errorCategory" = $4, "errorCode" = $5, "errorMessage" = $6,
            "retryable" = $7, "retryAt" = $8
          WHERE "publishingTargetId" = $1::uuid AND "attemptNumber" = $2 AND "status" = 'STARTED'
        `,
        [
          target.id,
          target.attemptNumber,
          failure.category === "OUTCOME_UNKNOWN" ? "OUTCOME_UNKNOWN" : "FAILED",
          failure.category,
          failure.providerCode,
          failure.safeMessage,
          failure.retryable,
          failure.nextAttemptAt,
        ],
      );
      const jobStatus = await this.refreshJobStatus(client, target.id);
      if (jobStatus === "FAILED" || jobStatus === "PARTIALLY_PUBLISHED") {
        await this.insertOutcomeEvent(client, target, "publish.failed");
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

  public async checkpointProviderOperation(
    target: PublishingTargetLease,
    encryptedState: EncryptedSecret,
  ): Promise<boolean> {
    const updated = await this.database.query(
      `
        UPDATE "publishing_targets" SET "providerStateCiphertext" = $4,
          "providerStateNonce" = $5, "providerStateTag" = $6,
          "providerStateKeyVersion" = $7, "updatedAt" = NOW()
        WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
          AND "stateVersion" = $3 AND "status" = 'PROCESSING'
      `,
      [
        target.id,
        target.workspaceId,
        target.stateVersion,
        Buffer.from(encryptedState.ciphertext),
        Buffer.from(encryptedState.nonce),
        Buffer.from(encryptedState.tag),
        encryptedState.keyVersion,
      ],
    );
    return updated.rowCount === 1;
  }

  public async deferForRateLimit(
    target: PublishingTargetLease,
    resetAt: Date,
    _quotaTypes: readonly string[],
  ): Promise<boolean> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `
          UPDATE "publishing_targets"
          SET "status" = 'WAITING_RATE_LIMIT', "nextAttemptAt" = $4,
            "attemptCount" = GREATEST("attemptCount" - 1, 0),
            "lastErrorCategory" = 'RATE_LIMIT',
            "lastErrorMessage" = 'Platform quota reservation deferred',
            "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
            AND "stateVersion" = $3 AND "status" = 'PROCESSING'
        `,
        [target.id, target.workspaceId, target.stateVersion, resetAt],
      );
      if (updated.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        `DELETE FROM "publishing_attempts" WHERE "publishingTargetId" = $1::uuid
          AND "attemptNumber" = $2 AND "status" = 'STARTED'`,
        [target.id, target.attemptNumber],
      );
      await this.refreshJobStatus(client, target.id);
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  private async refreshJobStatus(
    client: PoolClient,
    targetId: string,
  ): Promise<string> {
    const result = await client.query<AggregateRow>(
      `
        SELECT target."publishingJobId"::text AS "publishingJobId",
          COUNT(*)::text AS "total",
          COUNT(*) FILTER (WHERE target."status" = 'PUBLISHED')::text AS "published",
          COUNT(*) FILTER (WHERE target."status" = 'FAILED')::text AS "failed",
          COUNT(*) FILTER (WHERE target."status" = 'CANCELLED')::text AS "cancelled",
          COUNT(*) FILTER (WHERE target."status" IN ('RETRYING', 'WAITING_RATE_LIMIT', 'RECONCILING'))::text AS "retrying"
        FROM "publishing_targets" AS target
        WHERE target."publishingJobId" = (
          SELECT current_target."publishingJobId" FROM "publishing_targets" AS current_target WHERE current_target."id" = $1::uuid
        )
        GROUP BY target."publishingJobId"
      `,
      [targetId],
    );
    const aggregate = result.rows[0];
    if (aggregate === undefined) {
      throw new Error("Publishing aggregate disappeared");
    }
    const total = integer(aggregate.total);
    const published = integer(aggregate.published);
    const failed = integer(aggregate.failed);
    const cancelled = integer(aggregate.cancelled);
    const retrying = integer(aggregate.retrying);
    const terminal = published + failed + cancelled;
    const status =
      published === total
        ? "PUBLISHED"
        : terminal === total && published > 0
          ? "PARTIALLY_PUBLISHED"
          : terminal === total
            ? "FAILED"
            : retrying > 0
              ? "RETRYING"
              : "PROCESSING";
    await client.query(
      `UPDATE "publishing_jobs" SET "status" = $2::"PublishingJobStatus", "updatedAt" = NOW() WHERE "id" = $1::uuid`,
      [aggregate.publishingJobId, status],
    );
    return status;
  }

  private async insertOutcomeEvent(
    client: PoolClient,
    target: PublishingTargetLease,
    name: "publish.completed" | "publish.failed",
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO "outbox_events" (
          "id", "workspaceId", "name", "schemaVersion", "aggregateType", "aggregateId",
          "correlationId", "payload"
        ) VALUES ($1::uuid, $2::uuid, $3, 1, 'publishing_target', $4::uuid, $5, $6::jsonb)
      `,
      [
        randomUUID(),
        target.workspaceId,
        name,
        target.id,
        target.correlationId,
        JSON.stringify({ publishingTargetId: target.id }),
      ],
    );
  }
}
