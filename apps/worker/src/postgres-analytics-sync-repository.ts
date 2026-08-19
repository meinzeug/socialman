import { randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import type { ContentKind } from "@social-man/platform-core";

import type {
  AnalyticsObservation,
  AnalyticsPostSubject,
  AnalyticsSyncFailure,
  AnalyticsSyncLease,
  AnalyticsSyncRepository,
} from "./analytics-sync-processor.js";

interface AnalyticsSyncRow extends QueryResultRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly socialAccountId: string;
  readonly platform: string;
  readonly providerAccountId: string;
  readonly claimedBy: string;
  readonly stateVersion: number;
  readonly failureCount: number;
}

interface MetricDefinitionRow extends QueryResultRow {
  readonly id: string;
  readonly providerMetric: string;
}

interface AnalyticsPostRow extends QueryResultRow {
  readonly platformPostRecordId: string;
  readonly platformPostId: string;
  readonly contentKind: ContentKind;
  readonly publishedAt: Date;
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction error.
  }
}

export class PostgresAnalyticsSyncRepository implements AnalyticsSyncRepository {
  public constructor(private readonly database: Pool) {}

  public async claimDue(
    workerId: string,
    limit: number,
    staleAfterMs: number,
  ): Promise<readonly AnalyticsSyncLease[]> {
    const result = await this.database.query<AnalyticsSyncRow>(
      `
        WITH candidates AS (
          SELECT sync."id"
          FROM "sync_cursors" sync
          INNER JOIN "social_accounts" account ON account."id" = sync."socialAccountId"
          INNER JOIN "account_capabilities" capability
            ON capability."socialAccountId" = account."id"
            AND capability."key" = 'ANALYTICS_READ' AND capability."available" = true
          WHERE sync."resource" = 'analytics'
            AND account."status" IN ('ACTIVE', 'DEGRADED')
            AND COALESCE(sync."nextSyncAt", sync."createdAt") <= NOW()
            AND (sync."syncClaimedAt" IS NULL OR sync."syncClaimedAt" <
              NOW() - ($2::integer * INTERVAL '1 millisecond'))
          ORDER BY COALESCE(sync."nextSyncAt", sync."createdAt"), sync."id"
          FOR UPDATE OF sync SKIP LOCKED
          LIMIT $1
        ), claimed AS (
          UPDATE "sync_cursors" sync SET
            "syncClaimedAt" = NOW(), "syncClaimedBy" = $3,
            "stateVersion" = sync."stateVersion" + 1, "updatedAt" = NOW()
          FROM candidates WHERE sync."id" = candidates."id"
          RETURNING sync.*
        )
        SELECT claimed."id"::text AS "id", claimed."workspaceId"::text AS "workspaceId",
          claimed."socialAccountId"::text AS "socialAccountId",
          platform."slug" AS "platform", account."providerAccountId",
          claimed."syncClaimedBy" AS "claimedBy", claimed."stateVersion",
          claimed."failureCount"
        FROM claimed
        INNER JOIN "social_accounts" account ON account."id" = claimed."socialAccountId"
        INNER JOIN "platforms" platform ON platform."id" = account."platformId"
      `,
      [limit, staleAfterMs, workerId],
    );
    return result.rows;
  }

  public async listPostSubjects(
    lease: AnalyticsSyncLease,
    publishedSince: Date,
    contentKinds: readonly ContentKind[],
    limit: number,
  ): Promise<readonly AnalyticsPostSubject[]> {
    const result = await this.database.query<AnalyticsPostRow>(
      `
        SELECT post."id"::text AS "platformPostRecordId", post."platformPostId",
          post."contentKind"::text AS "contentKind", post."publishedAt"
        FROM "platform_posts" post
        WHERE post."workspaceId" = $1::uuid
          AND post."socialAccountId" = $2::uuid
          AND post."publishedAt" >= $3::timestamptz
          AND post."contentKind" = ANY($4::"ContentKind"[])
        ORDER BY post."lastSyncedAt" ASC NULLS FIRST,
          post."publishedAt" DESC, post."id"
        LIMIT $5
      `,
      [
        lease.workspaceId,
        lease.socialAccountId,
        publishedSince,
        contentKinds,
        limit,
      ],
    );
    return result.rows;
  }

  public async complete(
    lease: AnalyticsSyncLease,
    observations: readonly AnalyticsObservation[],
    processedPostRecordIds: readonly string[],
    nextSyncAt: Date,
  ): Promise<boolean> {
    if (observations.length > 5_000 || processedPostRecordIds.length > 100) {
      throw new Error("Adapter returned too many analytics observations");
    }
    const processedPosts = new Set(processedPostRecordIds);
    if (
      processedPosts.size !== processedPostRecordIds.length ||
      observations.some(
        (observation) =>
          (observation.subjectType === "ACCOUNT" &&
            (observation.platformPostRecordId !== null ||
              observation.platformPostId !== null)) ||
          (observation.subjectType === "POST" &&
            (observation.platformPostRecordId === null ||
              observation.platformPostId === null ||
              !processedPosts.has(observation.platformPostRecordId))),
      )
    ) {
      throw new Error("Analytics observation subjects are inconsistent");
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
      const definitions = new Map<string, string>();
      for (const observation of observations) {
        const { metric } = observation;
        const key = `${metric.providerMetric}\0${metric.definitionVersion}`;
        if (definitions.has(key)) continue;
        const result = await client.query<MetricDefinitionRow>(
          `
            INSERT INTO "metric_definitions" (
              "id", "platformSlug", "providerMetric", "normalizedName", "unit",
              "scope", "definition", "aggregationSafe", "definitionVersion"
            ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9)
            ON CONFLICT ("platformSlug", "providerMetric", "definitionVersion")
            DO UPDATE SET "normalizedName" = EXCLUDED."normalizedName",
              "unit" = EXCLUDED."unit", "scope" = EXCLUDED."scope",
              "definition" = EXCLUDED."definition",
              "aggregationSafe" = EXCLUDED."aggregationSafe"
            RETURNING "id"::text AS "id", "providerMetric"
          `,
          [
            randomUUID(),
            lease.platform,
            metric.providerMetric,
            metric.normalizedName,
            metric.unit,
            observation.subjectType,
            metric.definition,
            metric.aggregationSafe,
            metric.definitionVersion,
          ],
        );
        const definition = result.rows[0];
        if (definition === undefined) {
          throw new Error("Analytics metric definition disappeared");
        }
        definitions.set(key, definition.id);
      }
      const observedAt = new Date();
      const snapshots = observations.map((observation) => {
        const { metric } = observation;
        const definitionId = definitions.get(
          `${metric.providerMetric}\0${metric.definitionVersion}`,
        );
        if (definitionId === undefined) {
          throw new Error("Analytics metric definition is missing");
        }
        return {
          id: randomUUID(),
          metricDefinitionId: definitionId,
          platformPostRecordId: observation.platformPostRecordId,
          subjectKey:
            observation.subjectType === "ACCOUNT"
              ? `account:${lease.socialAccountId}:day:${metric.windowStart.slice(0, 10)}`
              : `post:${observation.platformPostRecordId ?? "missing"}:lifetime`,
          windowStart: metric.windowStart,
          windowEnd: metric.windowEnd,
          value: metric.value,
          rawPayload: metric.raw,
        };
      });
      if (snapshots.length > 0) {
        await client.query(
          `
            INSERT INTO "analytics_snapshots" (
              "id", "workspaceId", "socialAccountId", "platformPostId",
              "metricDefinitionId",
              "subjectKey", "windowStart", "windowEnd", "observedAt", "value",
              "rawPayload"
            ) SELECT seed."id", $1::uuid, $2::uuid, seed."platformPostRecordId",
              seed."metricDefinitionId",
              seed."subjectKey", seed."windowStart", seed."windowEnd", $3,
              seed."value", seed."rawPayload"
            FROM jsonb_to_recordset($4::jsonb) AS seed(
              "id" uuid, "platformPostRecordId" uuid,
              "metricDefinitionId" uuid, "subjectKey" text,
              "windowStart" timestamptz, "windowEnd" timestamptz,
              "value" numeric, "rawPayload" jsonb
            )
          `,
          [
            lease.workspaceId,
            lease.socialAccountId,
            observedAt,
            JSON.stringify(snapshots),
          ],
        );
      }
      if (processedPostRecordIds.length > 0) {
        await client.query(
          `UPDATE "platform_posts" SET "lastSyncedAt" = $3, "updatedAt" = NOW()
            WHERE "workspaceId" = $1::uuid AND "socialAccountId" = $2::uuid
              AND "id" = ANY($4::uuid[])`,
          [
            lease.workspaceId,
            lease.socialAccountId,
            observedAt,
            processedPostRecordIds,
          ],
        );
      }
      const updated = await client.query(
        `UPDATE "sync_cursors" SET "lastSyncedAt" = $4, "highWaterAt" = $4,
          "nextSyncAt" = $5, "failureCount" = 0, "lastError" = NULL,
          "syncClaimedAt" = NULL, "syncClaimedBy" = NULL, "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
            AND "stateVersion" = $3 AND "syncClaimedBy" = $6`,
        [
          lease.id,
          lease.workspaceId,
          lease.stateVersion,
          observedAt,
          nextSyncAt,
          lease.claimedBy,
        ],
      );
      if (updated.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        `UPDATE "social_accounts" SET "lastSyncedAt" = $3, "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid`,
        [lease.socialAccountId, lease.workspaceId, observedAt],
      );
      await client.query(
        `INSERT INTO "outbox_events" (
          "id", "workspaceId", "name", "schemaVersion", "aggregateType",
          "aggregateId", "correlationId", "payload"
        ) VALUES ($1::uuid, $2::uuid, 'analytics.updated', 1, 'sync_cursor',
          $3::uuid, $3::text, $4::jsonb)`,
        [
          randomUUID(),
          lease.workspaceId,
          lease.id,
          JSON.stringify({
            syncCursorId: lease.id,
            socialAccountId: lease.socialAccountId,
            observationCount: observations.length,
            postCount: processedPostRecordIds.length,
            observedAt: observedAt.toISOString(),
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

  public async fail(
    lease: AnalyticsSyncLease,
    failure: AnalyticsSyncFailure,
  ): Promise<boolean> {
    const updated = await this.database.query(
      `UPDATE "sync_cursors" SET "failureCount" = "failureCount" + 1,
        "lastError" = $4, "nextSyncAt" = $5, "syncClaimedAt" = NULL,
        "syncClaimedBy" = NULL, "updatedAt" = NOW()
        WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
          AND "stateVersion" = $3 AND "syncClaimedBy" = $6`,
      [
        lease.id,
        lease.workspaceId,
        lease.stateVersion,
        `${failure.category}: ${failure.safeMessage}`.slice(0, 500),
        failure.nextSyncAt,
        lease.claimedBy,
      ],
    );
    return updated.rowCount === 1;
  }

  public async deferForRateLimit(
    lease: AnalyticsSyncLease,
    resetAt: Date,
  ): Promise<boolean> {
    const updated = await this.database.query(
      `UPDATE "sync_cursors" SET "nextSyncAt" = $4,
        "lastError" = 'RATE_LIMIT: quota preflight deferred',
        "syncClaimedAt" = NULL, "syncClaimedBy" = NULL, "updatedAt" = NOW()
        WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
          AND "stateVersion" = $3 AND "syncClaimedBy" = $5`,
      [
        lease.id,
        lease.workspaceId,
        lease.stateVersion,
        resetAt,
        lease.claimedBy,
      ],
    );
    return updated.rowCount === 1;
  }
}
