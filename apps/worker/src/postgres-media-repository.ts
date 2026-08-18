import { randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import type {
  MediaFailure,
  MediaInspectionResult,
  MediaLease,
  MediaRepository,
} from "./media-processor.js";

interface MediaRow extends QueryResultRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly storageKey: string;
  readonly declaredMimeType: string;
  readonly declaredSizeBytes: string;
  readonly declaredKind: string;
  readonly stateVersion: number;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
}

function size(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error("Database returned an invalid declared media size");
  }
  return parsed;
}

function kind(value: string): MediaLease["declaredKind"] {
  if (value === "IMAGE" || value === "VIDEO") return value;
  throw new Error("Database returned an invalid media kind");
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction error.
  }
}

export class PostgresMediaProcessingRepository implements MediaRepository {
  public constructor(private readonly database: Pool) {}

  public async claimDueMedia(
    workerId: string,
    limit: number,
    staleAfterMs: number,
  ): Promise<readonly MediaLease[]> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const claimed = await client.query<
        { readonly id: string } & QueryResultRow
      >(
        `
          WITH candidates AS (
            SELECT asset."id"
            FROM "media_assets" AS asset
            WHERE (
              asset."state" = 'QUARANTINED'
              OR (
                asset."state" = 'INSPECTING'
                AND asset."processingStartedAt" < NOW() - ($2::integer * INTERVAL '1 millisecond')
              )
              OR (
                asset."state" = 'READY'
                AND (
                  (
                    asset."kind" = 'VIDEO'
                    AND EXISTS (
                      SELECT 1
                      FROM (VALUES ('youtube-video-v1'), ('meta-video-v1')) AS required("variantKey")
                      WHERE NOT EXISTS (
                        SELECT 1
                        FROM "media_variants" AS required_variant
                        WHERE required_variant."mediaAssetId" = asset."id"
                          AND required_variant."variantKey" = required."variantKey"
                          AND required_variant."state" = 'READY'
                      )
                    )
                  )
                  OR (
                    asset."kind" = 'IMAGE'
                    AND NOT EXISTS (
                      SELECT 1
                      FROM "media_variants" AS required_variant
                      WHERE required_variant."mediaAssetId" = asset."id"
                        AND required_variant."variantKey" = 'instagram-feed-jpeg-v1'
                        AND required_variant."state" = 'READY'
                    )
                  )
                )
              )
            )
              AND COALESCE(asset."nextAttemptAt", asset."uploadedAt", asset."createdAt") <= NOW()
              AND (asset."state" = 'READY' OR asset."attemptCount" < asset."maxAttempts")
            ORDER BY COALESCE(asset."nextAttemptAt", asset."uploadedAt", asset."createdAt") ASC, asset."id" ASC
            FOR UPDATE SKIP LOCKED
            LIMIT $1
          )
          UPDATE "media_assets" AS asset
          SET "state" = 'INSPECTING', "stateVersion" = asset."stateVersion" + 1,
            "attemptCount" = CASE
              WHEN asset."state" = 'READY' THEN 1
              ELSE asset."attemptCount" + 1
            END,
            "processingStartedAt" = NOW(),
            "lastErrorCategory" = NULL, "lastErrorMessage" = NULL,
            "rejectionReason" = NULL, "updatedAt" = NOW()
          FROM candidates
          WHERE asset."id" = candidates."id"
          RETURNING asset."id"::text AS "id"
        `,
        [limit, staleAfterMs],
      );
      if (claimed.rows.length === 0) {
        await client.query("COMMIT");
        return [];
      }
      const rows = await client.query<MediaRow>(
        `
          SELECT asset."id"::text AS "id", asset."workspaceId"::text AS "workspaceId",
            asset."storageKey", asset."declaredMimeType",
            asset."declaredSizeBytes"::text AS "declaredSizeBytes",
            asset."kind"::text AS "declaredKind", asset."stateVersion",
            asset."attemptCount" AS "attemptNumber", asset."maxAttempts"
          FROM "media_assets" AS asset
          WHERE asset."id" = ANY($1::uuid[])
          ORDER BY asset."id" ASC
        `,
        [claimed.rows.map((row) => row.id)],
      );
      await client.query("COMMIT");
      return rows.rows.map((row) => ({
        id: row.id,
        workspaceId: row.workspaceId,
        storageKey: row.storageKey,
        declaredMimeType: row.declaredMimeType,
        declaredSizeBytes: size(row.declaredSizeBytes),
        declaredKind: kind(row.declaredKind),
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

  public async completeMedia(
    lease: MediaLease,
    inspection: MediaInspectionResult,
  ): Promise<boolean> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const completed = await client.query(
        `
          UPDATE "media_assets"
          SET "state" = 'READY', "detectedMimeType" = $4, "sha256" = $5,
            "sizeBytes" = $6::bigint, "probeData" = $7::jsonb,
            "processingStartedAt" = NULL, "nextAttemptAt" = NULL,
            "lastErrorCategory" = NULL, "lastErrorMessage" = NULL,
            "rejectionReason" = NULL, "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
            AND "stateVersion" = $3 AND "state" = 'INSPECTING'
        `,
        [
          lease.id,
          lease.workspaceId,
          lease.stateVersion,
          inspection.file.detectedMimeType,
          inspection.file.sha256,
          inspection.file.sizeBytes,
          JSON.stringify(inspection.probe),
        ],
      );
      if (completed.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        `
          INSERT INTO "media_variants" (
            "id", "workspaceId", "mediaAssetId", "variantKey", "state", "storageKey",
            "mimeType", "sha256", "sizeBytes", "width", "height", "fps", "durationMs",
            "videoCodec", "audioCodec", "processingPlan", "updatedAt"
          ) VALUES (
            $1::uuid, $2::uuid, $3::uuid, 'original', 'READY', $4, $5, $6, $7::bigint,
            $8, $9, $10, $11, $12, $13, $14::jsonb, NOW()
          )
          ON CONFLICT ("mediaAssetId", "variantKey") DO UPDATE SET
            "state" = 'READY', "storageKey" = EXCLUDED."storageKey",
            "mimeType" = EXCLUDED."mimeType", "sha256" = EXCLUDED."sha256",
            "sizeBytes" = EXCLUDED."sizeBytes", "width" = EXCLUDED."width",
            "height" = EXCLUDED."height", "fps" = EXCLUDED."fps",
            "durationMs" = EXCLUDED."durationMs", "videoCodec" = EXCLUDED."videoCodec",
            "audioCodec" = EXCLUDED."audioCodec", "processingPlan" = EXCLUDED."processingPlan",
            "errorCode" = NULL, "errorMessage" = NULL, "updatedAt" = NOW()
        `,
        [
          randomUUID(),
          lease.workspaceId,
          lease.id,
          lease.storageKey,
          inspection.file.detectedMimeType,
          inspection.file.sha256,
          inspection.file.sizeBytes,
          inspection.probe.width,
          inspection.probe.height,
          inspection.probe.fps,
          inspection.probe.durationMs,
          inspection.probe.videoCodec,
          inspection.probe.audioCodec,
          JSON.stringify({ type: "ORIGINAL_INSPECTION", version: 1 }),
        ],
      );
      for (const variant of inspection.variants) {
        await client.query(
          `
            INSERT INTO "media_variants" (
              "id", "workspaceId", "mediaAssetId", "variantKey", "state", "storageKey",
              "mimeType", "sha256", "sizeBytes", "width", "height", "fps", "durationMs",
              "videoCodec", "audioCodec", "processingPlan", "updatedAt"
            ) VALUES (
              $1::uuid, $2::uuid, $3::uuid, $4, 'READY', $5, $6, $7, $8::bigint,
              $9, $10, $11, $12, $13, $14, $15::jsonb, NOW()
            )
            ON CONFLICT ("mediaAssetId", "variantKey") DO UPDATE SET
              "state" = 'READY', "storageKey" = EXCLUDED."storageKey",
              "mimeType" = EXCLUDED."mimeType", "sha256" = EXCLUDED."sha256",
              "sizeBytes" = EXCLUDED."sizeBytes", "width" = EXCLUDED."width",
              "height" = EXCLUDED."height", "fps" = EXCLUDED."fps",
              "durationMs" = EXCLUDED."durationMs", "videoCodec" = EXCLUDED."videoCodec",
              "audioCodec" = EXCLUDED."audioCodec", "processingPlan" = EXCLUDED."processingPlan",
              "errorCode" = NULL, "errorMessage" = NULL, "updatedAt" = NOW()
          `,
          [
            randomUUID(),
            lease.workspaceId,
            lease.id,
            variant.plan.variantKey,
            variant.storageKey,
            variant.file.detectedMimeType,
            variant.file.sha256,
            variant.file.sizeBytes,
            variant.probe.width,
            variant.probe.height,
            variant.probe.fps,
            variant.probe.durationMs,
            variant.probe.videoCodec,
            variant.probe.audioCodec,
            JSON.stringify({
              type: "FFMPEG_TRANSCODE",
              sourceVariantKey: "original",
              sourceSha256: inspection.file.sha256,
              ...variant.plan,
            }),
          ],
        );
      }
      await client.query(
        `
          INSERT INTO "outbox_events" (
            "id", "workspaceId", "name", "schemaVersion", "aggregateType", "aggregateId",
            "correlationId", "payload"
          ) VALUES ($1::uuid, $2::uuid, 'media.ready', 1, 'media_asset', $3::uuid, $3::text, $4::jsonb)
        `,
        [
          randomUUID(),
          lease.workspaceId,
          lease.id,
          JSON.stringify({ mediaAssetId: lease.id }),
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

  public async failMedia(
    lease: MediaLease,
    failure: MediaFailure,
  ): Promise<boolean> {
    const updated = await this.database.query(
      `
        UPDATE "media_assets"
        SET "state" = $4::"MediaState", "nextAttemptAt" = $5,
          "processingStartedAt" = NULL, "lastErrorCategory" = $6,
          "lastErrorMessage" = $7,
          "rejectionReason" = CASE WHEN $4 = 'REJECTED' THEN $7 ELSE NULL END,
          "updatedAt" = NOW()
        WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
          AND "stateVersion" = $3 AND "state" = 'INSPECTING'
      `,
      [
        lease.id,
        lease.workspaceId,
        lease.stateVersion,
        failure.state,
        failure.nextAttemptAt,
        failure.category,
        failure.safeMessage,
      ],
    );
    return updated.rowCount === 1;
  }
}
