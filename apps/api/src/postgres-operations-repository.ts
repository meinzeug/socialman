import { createHash, randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import { DomainError } from "@social-man/shared";

import type {
  AIUsageView,
  AnalyticsMetricView,
  AuditEntryView,
  CalendarEntryView,
  NotificationView,
  OperationsActor,
  OperationsRepository,
  SearchResultView,
  SystemStatusView,
} from "./operations-routes.js";

interface CalendarRow extends QueryResultRow {
  readonly id: string;
  readonly contentItemId: string;
  readonly contentTitle: string | null;
  readonly brandName: string;
  readonly status: string;
  readonly scheduledAt: Date;
  readonly requestedZone: string | null;
  readonly targets: unknown;
}

interface AnalyticsRow extends QueryResultRow {
  readonly platform: string;
  readonly providerMetric: string;
  readonly normalizedName: string | null;
  readonly unit: string;
  readonly definition: string;
  readonly aggregationSafe: boolean;
  readonly subjectKey: string;
  readonly value: string;
  readonly totalValue: string;
  readonly observedAt: Date;
}

interface UsageRow extends QueryResultRow {
  readonly provider: string;
  readonly model: string;
  readonly taskType: string;
  readonly inputTokens: string;
  readonly outputTokens: string;
  readonly costMicros: string;
  readonly currency: string | null;
}

interface NotificationRow extends QueryResultRow {
  readonly id: string;
  readonly severity: string;
  readonly status: string;
  readonly type: string;
  readonly title: string;
  readonly message: string;
  readonly actionUrl: string | null;
  readonly createdAt: Date;
  readonly readAt: Date | null;
}

interface AuditRow extends QueryResultRow {
  readonly id: string;
  readonly actorType: string;
  readonly actorName: string | null;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly reason: string | null;
  readonly correlationId: string;
  readonly occurredAt: Date;
}

interface SearchRow extends QueryResultRow {
  readonly id: string;
  readonly type: SearchResultView["type"];
  readonly title: string;
  readonly subtitle: string | null;
  readonly href: string;
  readonly occurredAt: Date | null;
}

function notificationView(row: NotificationRow): NotificationView {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    readAt: row.readAt?.toISOString() ?? null,
  };
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original database error.
  }
}

function safeNumber(value: string): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

export class PostgresOperationsRepository implements OperationsRepository {
  public constructor(private readonly database: Pool) {}

  public async listCalendar(
    actor: OperationsActor,
    from: string,
    to: string,
  ): Promise<readonly CalendarEntryView[]> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<CalendarRow>(
        `
          SELECT job."id"::text, job."contentItemId"::text, content."title" AS "contentTitle",
            brand."name" AS "brandName", job."status"::text, job."scheduledAt",
            job."requestedZone",
            COALESCE(jsonb_agg(jsonb_build_object(
              'id', target."id", 'platform', platform."slug",
              'accountDisplayName', account."displayName", 'status', target."status"
            ) ORDER BY platform."slug", account."displayName")
              FILTER (WHERE target."id" IS NOT NULL), '[]'::jsonb) AS "targets"
          FROM "publishing_jobs" AS job
          JOIN "content_items" AS content ON content."id" = job."contentItemId"
          JOIN "brands" AS brand ON brand."id" = content."brandId"
          LEFT JOIN "publishing_targets" AS target ON target."publishingJobId" = job."id"
          LEFT JOIN "social_accounts" AS account ON account."id" = target."socialAccountId"
          LEFT JOIN "platforms" AS platform ON platform."id" = account."platformId"
          WHERE job."scheduledAt" >= $1::timestamptz AND job."scheduledAt" < $2::timestamptz
          GROUP BY job."id", content."title", brand."name"
          ORDER BY job."scheduledAt" ASC, job."id" ASC
          LIMIT 500
        `,
        [from, to],
      );
      return result.rows.map((row) => ({
        id: row.id,
        contentItemId: row.contentItemId,
        contentTitle: row.contentTitle,
        brandName: row.brandName,
        status: row.status,
        scheduledAt: row.scheduledAt.toISOString(),
        requestedZone: row.requestedZone,
        targets: row.targets as CalendarEntryView["targets"],
      }));
    });
  }

  public async getAnalytics(
    actor: OperationsActor,
    from: string,
    to: string,
  ): Promise<readonly AnalyticsMetricView[]> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<AnalyticsRow>(
        `
          WITH latest AS (
            SELECT DISTINCT ON (snapshot."socialAccountId", snapshot."subjectKey", snapshot."metricDefinitionId")
              snapshot.*
            FROM "analytics_snapshots" AS snapshot
            WHERE snapshot."observedAt" >= $1::timestamptz
              AND snapshot."observedAt" < $2::timestamptz
            ORDER BY snapshot."socialAccountId", snapshot."subjectKey",
              snapshot."metricDefinitionId", snapshot."observedAt" DESC
          )
          SELECT platform."slug" AS "platform", metric."providerMetric",
            metric."normalizedName", metric."unit", metric."definition",
            metric."aggregationSafe", latest."subjectKey", latest."value"::text,
            SUM(latest."value") OVER (
              PARTITION BY platform."slug", metric."providerMetric", metric."unit"
            )::text AS "totalValue",
            latest."observedAt"
          FROM latest
          JOIN "social_accounts" AS account ON account."id" = latest."socialAccountId"
          JOIN "platforms" AS platform ON platform."id" = account."platformId"
          JOIN "metric_definitions" AS metric ON metric."id" = latest."metricDefinitionId"
          ORDER BY platform."slug", metric."providerMetric", latest."subjectKey"
        `,
        [from, to],
      );
      const groups = new Map<string, AnalyticsMetricView>();
      for (const row of result.rows) {
        const key = `${row.platform}\0${row.providerMetric}\0${row.unit}`;
        const current = groups.get(key);
        const point = {
          subjectKey: row.subjectKey,
          value: row.value,
          observedAt: row.observedAt.toISOString(),
        };
        if (current === undefined) {
          groups.set(key, {
            platform: row.platform,
            providerMetric: row.providerMetric,
            normalizedName: row.normalizedName,
            unit: row.unit,
            definition: row.definition,
            aggregationSafe: row.aggregationSafe,
            total: row.aggregationSafe ? row.totalValue : null,
            points: [point],
          });
        } else {
          groups.set(key, {
            ...current,
            points: [...current.points, point],
          });
        }
      }
      return [...groups.values()];
    });
  }

  public async getAIUsage(
    actor: OperationsActor,
    from: string,
    to: string,
  ): Promise<AIUsageView> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<UsageRow>(
        `
          SELECT "provider", "model", "taskType",
            COALESCE(SUM("inputTokens"), 0)::text AS "inputTokens",
            COALESCE(SUM("outputTokens"), 0)::text AS "outputTokens",
            COALESCE(SUM("costMicros"), 0)::text AS "costMicros",
            CASE WHEN COUNT(DISTINCT "currency") = 1 THEN MIN("currency") ELSE NULL END AS "currency"
          FROM "ai_usage_records"
          WHERE "occurredAt" >= $1::timestamptz AND "occurredAt" < $2::timestamptz
          GROUP BY "provider", "model", "taskType"
          ORDER BY "provider", "model", "taskType"
        `,
        [from, to],
      );
      const completed = await client.query<{ readonly count: string }>(
        `
          SELECT COUNT(*)::text AS "count" FROM "ai_analyses"
          WHERE "status" = 'COMPLETED' AND "completedAt" >= $1::timestamptz
            AND "completedAt" < $2::timestamptz
        `,
        [from, to],
      );
      const groups = result.rows.map((row) => ({
        provider: row.provider,
        model: row.model,
        taskType: row.taskType,
        inputTokens: safeNumber(row.inputTokens),
        outputTokens: safeNumber(row.outputTokens),
        costMicros: row.costMicros,
      }));
      return {
        inputTokens: groups.reduce((sum, row) => sum + row.inputTokens, 0),
        outputTokens: groups.reduce((sum, row) => sum + row.outputTokens, 0),
        costMicros: groups
          .reduce((sum, row) => sum + BigInt(row.costMicros), 0n)
          .toString(),
        currency:
          new Set(result.rows.map((row) => row.currency).filter(Boolean))
            .size === 1
            ? (result.rows.find((row) => row.currency !== null)?.currency ??
              null)
            : null,
        analysesCompleted: safeNumber(completed.rows[0]?.count ?? "0"),
        groups,
      };
    });
  }

  public async listNotifications(
    actor: OperationsActor,
    status: string | undefined,
    limit: number,
  ): Promise<readonly NotificationView[]> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<NotificationRow>(
        `
          SELECT "id"::text, "severity"::text, "status"::text, "type", "title",
            "message", "actionUrl", "createdAt", "readAt"
          FROM "notifications"
          WHERE ($1::text IS NULL OR "status"::text = $1)
          ORDER BY "createdAt" DESC, "id" DESC
          LIMIT $2
        `,
        [status ?? null, limit],
      );
      return result.rows.map(notificationView);
    });
  }

  public async markNotificationRead(
    actor: OperationsActor,
    notificationId: string,
    correlationId: string,
  ): Promise<NotificationView> {
    return this.withContext(actor, "write", async (client) => {
      const result = await client.query<NotificationRow>(
        `
          UPDATE "notifications" SET "status" = 'READ', "readAt" = COALESCE("readAt", NOW())
          WHERE "id" = $1::uuid
          RETURNING "id"::text, "severity"::text, "status"::text, "type", "title",
            "message", "actionUrl", "createdAt", "readAt"
        `,
        [notificationId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new DomainError("VALIDATION_ERROR", "Notification not found");
      }
      await client.query(
        `
          INSERT INTO "audit_logs" (
            "id", "workspaceId", "actorUserId", "actorType", "action",
            "resourceType", "resourceId", "correlationId", "metadata", "entryHash"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'USER', 'notification.read',
            'notification', $4, $5, '{}'::jsonb, $6)
        `,
        [
          randomUUID(),
          actor.workspaceId,
          actor.userId,
          notificationId,
          correlationId,
          createHash("sha256")
            .update(`${actor.workspaceId}:${notificationId}:${correlationId}`)
            .digest("hex"),
        ],
      );
      return notificationView(row);
    });
  }

  public async listAudit(
    actor: OperationsActor,
    limit: number,
  ): Promise<readonly AuditEntryView[]> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<AuditRow>(
        `
          SELECT audit."id"::text, audit."actorType", actor."displayName" AS "actorName",
            audit."action", audit."resourceType", audit."resourceId", audit."reason",
            audit."correlationId", audit."occurredAt"
          FROM "audit_logs" AS audit
          LEFT JOIN "users" AS actor ON actor."id" = audit."actorUserId"
          ORDER BY audit."occurredAt" DESC, audit."id" DESC
          LIMIT $1
        `,
        [limit],
      );
      return result.rows.map((row) => ({
        ...row,
        occurredAt: row.occurredAt.toISOString(),
      }));
    });
  }

  public async search(
    actor: OperationsActor,
    query: string,
    limit: number,
  ): Promise<readonly SearchResultView[]> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<SearchRow>(
        `
          WITH results AS (
            SELECT content."id"::text, 'CONTENT'::text AS "type",
              COALESCE(content."title", 'Ohne Titel') AS "title",
              LEFT(content."text", 180) AS "subtitle", '/content' AS "href",
              content."updatedAt" AS "occurredAt"
            FROM "content_items" AS content
            WHERE COALESCE(content."title", '') ILIKE '%' || $1 || '%'
              OR content."text" ILIKE '%' || $1 || '%'
            UNION ALL
            SELECT comment."id"::text, 'COMMENT', comment."authorName",
              LEFT(comment."text", 180), '/inbox', comment."publishedAt"
            FROM "comments" AS comment
            WHERE comment."authorName" ILIKE '%' || $1 || '%'
              OR comment."text" ILIKE '%' || $1 || '%'
            UNION ALL
            SELECT account."id"::text, 'ACCOUNT', account."displayName",
              account."username", '/accounts', account."updatedAt"
            FROM "social_accounts" AS account
            WHERE account."displayName" ILIKE '%' || $1 || '%'
              OR COALESCE(account."username", '') ILIKE '%' || $1 || '%'
            UNION ALL
            SELECT post."id"::text, 'POST', post."platformPostId",
              post."platformUrl", '/content', post."publishedAt"
            FROM "platform_posts" AS post
            WHERE post."platformPostId" ILIKE '%' || $1 || '%'
            UNION ALL
            SELECT member."userId"::text, 'USER', users."displayName",
              member."role"::text, '/settings', member."createdAt"
            FROM "workspace_members" AS member
            JOIN "users" ON users."id" = member."userId"
            WHERE users."displayName" ILIKE '%' || $1 || '%'
          )
          SELECT * FROM results
          ORDER BY "occurredAt" DESC NULLS LAST, "id" ASC
          LIMIT $2
        `,
        [query, limit],
      );
      return result.rows.map((row) => ({
        ...row,
        occurredAt: row.occurredAt?.toISOString() ?? null,
      }));
    });
  }

  public async getSystemStatus(
    actor: OperationsActor,
  ): Promise<SystemStatusView> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<{
        readonly outbox: unknown;
        readonly publishingQueued: string;
        readonly publishingFailed: string;
        readonly mediaProcessing: string;
        readonly mediaFailed: string;
        readonly expiringRateLimits: string;
        readonly lastEventAt: Date | null;
      }>(`
        SELECT
          (SELECT COALESCE(jsonb_object_agg(counts.status, counts.total), '{}'::jsonb)
            FROM (SELECT "status"::text AS status, COUNT(*) AS total
              FROM "outbox_events" GROUP BY "status") counts) AS "outbox",
          (SELECT COUNT(*)::text FROM "publishing_targets"
            WHERE "status" IN ('QUEUED', 'WAITING_RATE_LIMIT', 'PROCESSING', 'UPLOADING', 'RECONCILING', 'RETRYING')) AS "publishingQueued",
          (SELECT COUNT(*)::text FROM "publishing_targets" WHERE "status" = 'FAILED') AS "publishingFailed",
          (SELECT COUNT(*)::text FROM "media_assets" WHERE "state" IN ('QUARANTINED', 'INSPECTING')) AS "mediaProcessing",
          (SELECT COUNT(*)::text FROM "media_assets" WHERE "state" = 'REJECTED') AS "mediaFailed",
          (SELECT COUNT(*)::text FROM "rate_limit_buckets"
            WHERE "remaining" IS NOT NULL AND "remaining" <= 5
              AND ("resetAt" IS NULL OR "resetAt" > NOW())) AS "expiringRateLimits",
          (SELECT MAX("createdAt") FROM "outbox_events") AS "lastEventAt"
      `);
      const row = result.rows[0];
      if (row === undefined)
        throw new Error("System status query returned no row");
      const outbox = row.outbox as Record<string, number>;
      return {
        outbox,
        publishingQueued: safeNumber(row.publishingQueued),
        publishingFailed: safeNumber(row.publishingFailed),
        mediaProcessing: safeNumber(row.mediaProcessing),
        mediaFailed: safeNumber(row.mediaFailed),
        expiringRateLimits: safeNumber(row.expiringRateLimits),
        lastEventAt: row.lastEventAt?.toISOString() ?? null,
      };
    });
  }

  private async withContext<Result>(
    actor: OperationsActor,
    mode: "read" | "write",
    operation: (client: PoolClient) => Promise<Result>,
  ): Promise<Result> {
    const client = await this.database.connect();
    try {
      await client.query(mode === "read" ? "BEGIN READ ONLY" : "BEGIN");
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [
        actor.userId,
      ]);
      await client.query(
        "SELECT set_config('app.current_workspace_id', $1, true)",
        [actor.workspaceId],
      );
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
