import { randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import { DomainError } from "@social-man/shared";

import type {
  PrivacyActor,
  PrivacyExportView,
  PrivacyOverview,
  PrivacyRepository,
  RetentionPolicyView,
  WorkspaceDeletionView,
} from "./privacy-routes.js";

interface OverviewRow extends QueryResultRow {
  readonly workspaceSlug: string;
  readonly rawPayloadDays: number | null;
  readonly commentRetentionDays: number | null;
  readonly analyticsRetentionDays: number | null;
  readonly aiPayloadDays: number | null;
  readonly notificationDays: number | null;
  readonly auditDays: number | null;
  readonly outboxDays: number | null;
  readonly exportAvailabilityDays: number | null;
  readonly backupMaximumDays: number | null;
  readonly lastAppliedAt: Date | null;
  readonly policyUpdatedAt: Date | null;
  readonly workspaceUpdatedAt: Date;
}

interface ExportRow extends QueryResultRow {
  readonly id: string;
  readonly status: PrivacyExportView["status"];
  readonly objectKey: string | null;
  readonly sha256: string | null;
  readonly sizeBytes: string | null;
  readonly expiresAt: Date | null;
  readonly completedAt: Date | null;
  readonly errorMessage: string | null;
  readonly createdAt: Date;
}

interface DeletionRow extends QueryResultRow {
  readonly id: string;
  readonly status: WorkspaceDeletionView["status"];
  readonly scheduledFor: Date;
  readonly createdAt: Date;
  readonly lastError: string | null;
}

const DEFAULT_POLICY = {
  rawPayloadDays: 30,
  commentRetentionDays: 730,
  analyticsRetentionDays: 730,
  aiPayloadDays: 90,
  notificationDays: 180,
  auditDays: 2_555,
  outboxDays: 30,
  exportAvailabilityDays: 7,
  backupMaximumDays: 35,
} as const;

function safeSize(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error("Database returned an invalid export size");
  }
  return parsed;
}

function mapExport(row: ExportRow, now = new Date()): PrivacyExportView {
  return {
    id: row.id,
    status: row.status,
    sha256: row.sha256,
    sizeBytes: safeSize(row.sizeBytes),
    downloadAvailable:
      row.status === "READY" &&
      row.objectKey !== null &&
      row.expiresAt !== null &&
      row.expiresAt > now,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapDeletion(row: DeletionRow): WorkspaceDeletionView {
  return {
    id: row.id,
    status: row.status,
    scheduledFor: row.scheduledFor.toISOString(),
    createdAt: row.createdAt.toISOString(),
    lastError: row.lastError,
  };
}

function policyFrom(row: OverviewRow): RetentionPolicyView {
  return {
    rawPayloadDays: row.rawPayloadDays ?? DEFAULT_POLICY.rawPayloadDays,
    commentRetentionDays:
      row.commentRetentionDays ?? DEFAULT_POLICY.commentRetentionDays,
    analyticsRetentionDays:
      row.analyticsRetentionDays ?? DEFAULT_POLICY.analyticsRetentionDays,
    aiPayloadDays: row.aiPayloadDays ?? DEFAULT_POLICY.aiPayloadDays,
    notificationDays: row.notificationDays ?? DEFAULT_POLICY.notificationDays,
    auditDays: row.auditDays ?? DEFAULT_POLICY.auditDays,
    outboxDays: row.outboxDays ?? DEFAULT_POLICY.outboxDays,
    exportAvailabilityDays:
      row.exportAvailabilityDays ?? DEFAULT_POLICY.exportAvailabilityDays,
    backupMaximumDays:
      row.backupMaximumDays ?? DEFAULT_POLICY.backupMaximumDays,
    lastAppliedAt: row.lastAppliedAt?.toISOString() ?? null,
    updatedAt: (row.policyUpdatedAt ?? row.workspaceUpdatedAt).toISOString(),
  };
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original database failure.
  }
}

export class PostgresPrivacyRepository implements PrivacyRepository {
  public constructor(private readonly database: Pool) {}

  public async getOverview(actor: PrivacyActor): Promise<PrivacyOverview> {
    return this.withContext(actor, "read", async (client) => {
      const overview = await client.query<OverviewRow>(`
        SELECT workspace."slug" AS "workspaceSlug",
          policy."rawPayloadDays", policy."commentRetentionDays",
          policy."analyticsRetentionDays", policy."aiPayloadDays",
          policy."notificationDays", policy."auditDays", policy."outboxDays",
          policy."exportAvailabilityDays", policy."backupMaximumDays",
          policy."lastAppliedAt", policy."updatedAt" AS "policyUpdatedAt",
          workspace."updatedAt" AS "workspaceUpdatedAt"
        FROM "workspaces" AS workspace
        LEFT JOIN "workspace_retention_policies" AS policy
          ON policy."workspaceId" = workspace."id"
        WHERE workspace."id" = current_setting('app.current_workspace_id')::uuid
      `);
      const row = overview.rows[0];
      if (row === undefined) {
        throw new DomainError("VALIDATION_ERROR", "Workspace not found");
      }
      const exports = await client.query<ExportRow>(`
        SELECT "id"::text AS "id", "status"::text AS "status", "objectKey",
          "sha256", "sizeBytes"::text AS "sizeBytes", "expiresAt", "completedAt",
          "errorMessage", "createdAt"
        FROM "privacy_exports"
        ORDER BY "createdAt" DESC, "id" DESC
        LIMIT 10
      `);
      const deletion = await client.query<DeletionRow>(`
        SELECT "id"::text AS "id", "status"::text AS "status", "scheduledFor",
          "createdAt", "lastError"
        FROM "workspace_deletion_requests"
        LIMIT 1
      `);
      return {
        workspaceSlug: row.workspaceSlug,
        policy: policyFrom(row),
        exports: exports.rows.map((item) => mapExport(item)),
        deletion:
          deletion.rows[0] === undefined ? null : mapDeletion(deletion.rows[0]),
      };
    });
  }

  public async updateRetention(
    actor: PrivacyActor,
    policy: Omit<RetentionPolicyView, "lastAppliedAt" | "updatedAt">,
    correlationId: string,
  ): Promise<RetentionPolicyView> {
    return this.withContext(actor, "write", async (client) => {
      const result = await client.query<OverviewRow>(
        `
          INSERT INTO "workspace_retention_policies" (
            "workspaceId", "rawPayloadDays", "commentRetentionDays",
            "analyticsRetentionDays", "aiPayloadDays", "notificationDays",
            "auditDays", "outboxDays", "exportAvailabilityDays",
            "backupMaximumDays", "updatedById", "updatedAt"
          ) VALUES (
            $1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::uuid, NOW()
          )
          ON CONFLICT ("workspaceId") DO UPDATE SET
            "rawPayloadDays" = EXCLUDED."rawPayloadDays",
            "commentRetentionDays" = EXCLUDED."commentRetentionDays",
            "analyticsRetentionDays" = EXCLUDED."analyticsRetentionDays",
            "aiPayloadDays" = EXCLUDED."aiPayloadDays",
            "notificationDays" = EXCLUDED."notificationDays",
            "auditDays" = EXCLUDED."auditDays", "outboxDays" = EXCLUDED."outboxDays",
            "exportAvailabilityDays" = EXCLUDED."exportAvailabilityDays",
            "backupMaximumDays" = EXCLUDED."backupMaximumDays",
            "updatedById" = EXCLUDED."updatedById", "updatedAt" = NOW()
          RETURNING
            ''::text AS "workspaceSlug", "rawPayloadDays", "commentRetentionDays",
            "analyticsRetentionDays", "aiPayloadDays", "notificationDays",
            "auditDays", "outboxDays", "exportAvailabilityDays",
            "backupMaximumDays", "lastAppliedAt", "updatedAt" AS "policyUpdatedAt",
            "updatedAt" AS "workspaceUpdatedAt"
        `,
        [
          actor.workspaceId,
          policy.rawPayloadDays,
          policy.commentRetentionDays,
          policy.analyticsRetentionDays,
          policy.aiPayloadDays,
          policy.notificationDays,
          policy.auditDays,
          policy.outboxDays,
          policy.exportAvailabilityDays,
          policy.backupMaximumDays,
          actor.userId,
        ],
      );
      await this.audit(client, actor, {
        action: "privacy.retention_updated",
        resourceType: "workspace_retention_policy",
        resourceId: actor.workspaceId,
        correlationId,
        metadata: policy,
      });
      const row = result.rows[0];
      if (row === undefined)
        throw new Error("Retention update returned no row");
      return policyFrom(row);
    });
  }

  public async requestExport(
    actor: PrivacyActor,
    correlationId: string,
  ): Promise<PrivacyExportView> {
    return this.withContext(actor, "write", async (client) => {
      await client.query(
        `SELECT 1 FROM "workspaces" WHERE "id" = $1::uuid FOR UPDATE`,
        [actor.workspaceId],
      );
      const active = await client.query(
        `SELECT 1 FROM "privacy_exports" WHERE "status" IN ('QUEUED', 'PROCESSING') LIMIT 1`,
      );
      if (active.rowCount !== 0) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "A workspace export is already in progress",
        );
      }
      const exportId = randomUUID();
      const created = await client.query<ExportRow>(
        `
          INSERT INTO "privacy_exports" (
            "id", "workspaceId", "requestedById", "status", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'QUEUED', NOW())
          RETURNING "id"::text AS "id", "status"::text AS "status", "objectKey",
            "sha256", "sizeBytes"::text AS "sizeBytes", "expiresAt", "completedAt",
            "errorMessage", "createdAt"
        `,
        [exportId, actor.workspaceId, actor.userId],
      );
      await this.audit(client, actor, {
        action: "privacy.export_requested",
        resourceType: "privacy_export",
        resourceId: exportId,
        correlationId,
        metadata: {},
      });
      await this.outbox(client, actor.workspaceId, {
        name: "privacy.export_requested",
        aggregateType: "privacy_export",
        aggregateId: exportId,
        correlationId,
      });
      const row = created.rows[0];
      if (row === undefined) throw new Error("Privacy export returned no row");
      return mapExport(row);
    });
  }

  public async getExportDownload(
    actor: PrivacyActor,
    exportId: string,
  ): Promise<{ readonly objectKey: string; readonly expiresAt: Date }> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<
        {
          readonly objectKey: string;
          readonly expiresAt: Date;
        } & QueryResultRow
      >(
        `
          SELECT "objectKey", "expiresAt"
          FROM "privacy_exports"
          WHERE "id" = $1::uuid AND "status" = 'READY'
            AND "objectKey" IS NOT NULL AND "expiresAt" > NOW()
        `,
        [exportId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Privacy export is unavailable or expired",
        );
      }
      return row;
    });
  }

  public async requestDeletion(
    actor: PrivacyActor,
    confirmation: string,
    correlationId: string,
  ): Promise<WorkspaceDeletionView> {
    return this.withContext(actor, "write", async (client) => {
      const workspace = await client.query<
        {
          readonly slug: string;
          readonly deletionScheduledAt: Date | null;
        } & QueryResultRow
      >(
        `SELECT "slug", "deletionScheduledAt" FROM "workspaces" WHERE "id" = $1::uuid FOR UPDATE`,
        [actor.workspaceId],
      );
      const current = workspace.rows[0];
      if (current === undefined) {
        throw new DomainError("VALIDATION_ERROR", "Workspace not found");
      }
      if (confirmation !== current.slug) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Workspace slug confirmation does not match",
        );
      }
      if (current.deletionScheduledAt !== null) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Workspace deletion is already scheduled",
        );
      }
      const requestId = randomUUID();
      const created = await client.query<DeletionRow>(
        `
          INSERT INTO "workspace_deletion_requests" (
            "id", "workspaceId", "requestedById", "status", "scheduledFor", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'PENDING', NOW() + INTERVAL '7 days', NOW())
          RETURNING "id"::text AS "id", "status"::text AS "status",
            "scheduledFor", "createdAt", "lastError"
        `,
        [requestId, actor.workspaceId, actor.userId],
      );
      await client.query(
        `UPDATE "workspaces" SET "deletionScheduledAt" = NOW() + INTERVAL '7 days', "updatedAt" = NOW() WHERE "id" = $1::uuid`,
        [actor.workspaceId],
      );
      const cancelledJobs = await client.query<
        { readonly publishingJobId: string } & QueryResultRow
      >(
        `
          UPDATE "publishing_targets" AS target
          SET "status" = 'CANCELLED', "nextAttemptAt" = NULL, "updatedAt" = NOW()
          WHERE target."workspaceId" = $1::uuid
            AND target."status" NOT IN ('PUBLISHED', 'FAILED', 'CANCELLED')
          RETURNING target."publishingJobId"::text AS "publishingJobId"
        `,
        [actor.workspaceId],
      );
      if (cancelledJobs.rows.length > 0) {
        await client.query(
          `
            UPDATE "publishing_jobs" AS job
            SET "status" = CASE
                WHEN EXISTS (
                  SELECT 1 FROM "publishing_targets" AS target
                  WHERE target."publishingJobId" = job."id"
                    AND target."status" = 'PUBLISHED'
                ) THEN 'PARTIALLY_PUBLISHED'::"PublishingJobStatus"
                ELSE 'CANCELLED'::"PublishingJobStatus"
              END,
              "updatedAt" = NOW()
            WHERE job."workspaceId" = $1::uuid
              AND job."id" = ANY($2::uuid[])
          `,
          [
            actor.workspaceId,
            [...new Set(cancelledJobs.rows.map((job) => job.publishingJobId))],
          ],
        );
      }
      await this.audit(client, actor, {
        action: "privacy.workspace_deletion_scheduled",
        resourceType: "workspace",
        resourceId: actor.workspaceId,
        correlationId,
        metadata: { requestId, graceDays: 7 },
      });
      const row = created.rows[0];
      if (row === undefined)
        throw new Error("Deletion request returned no row");
      return mapDeletion(row);
    });
  }

  public async cancelDeletion(
    actor: PrivacyActor,
    correlationId: string,
  ): Promise<void> {
    await this.withContext(actor, "write", async (client) => {
      const removed = await client.query<
        { readonly id: string } & QueryResultRow
      >(
        `
          DELETE FROM "workspace_deletion_requests"
          WHERE "status" IN ('PENDING', 'FAILED')
          RETURNING "id"::text AS "id"
        `,
      );
      const requestId = removed.rows[0]?.id;
      if (requestId === undefined) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Workspace deletion cannot be cancelled",
        );
      }
      await client.query(
        `UPDATE "workspaces" SET "deletionScheduledAt" = NULL, "deletionStartedAt" = NULL, "updatedAt" = NOW() WHERE "id" = $1::uuid`,
        [actor.workspaceId],
      );
      await this.audit(client, actor, {
        action: "privacy.workspace_deletion_cancelled",
        resourceType: "workspace",
        resourceId: actor.workspaceId,
        correlationId,
        metadata: { requestId },
      });
    });
  }

  private async audit(
    client: PoolClient,
    actor: PrivacyActor,
    event: {
      readonly action: string;
      readonly resourceType: string;
      readonly resourceId: string;
      readonly correlationId: string;
      readonly metadata: Readonly<Record<string, unknown>>;
    },
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO "audit_logs" (
          "id", "workspaceId", "actorUserId", "actorType", "action",
          "resourceType", "resourceId", "correlationId", "metadata"
        ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'USER', $4, $5, $6, $7, $8::jsonb)
      `,
      [
        randomUUID(),
        actor.workspaceId,
        actor.userId,
        event.action,
        event.resourceType,
        event.resourceId,
        event.correlationId,
        JSON.stringify(event.metadata),
      ],
    );
  }

  private async outbox(
    client: PoolClient,
    workspaceId: string,
    event: {
      readonly name: string;
      readonly aggregateType: string;
      readonly aggregateId: string;
      readonly correlationId: string;
    },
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
        workspaceId,
        event.name,
        event.aggregateType,
        event.aggregateId,
        event.correlationId,
        JSON.stringify({ id: event.aggregateId }),
      ],
    );
  }

  private async withContext<Result>(
    actor: PrivacyActor,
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
