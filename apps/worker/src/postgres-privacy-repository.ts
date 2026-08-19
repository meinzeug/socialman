import { createHash, randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import {
  PRIVACY_EXPORT_TABLES,
  type ExpiredPrivacyExport,
  type PrivacyDeletionLease,
  type PrivacyExportHeader,
  type PrivacyExportLease,
  type PrivacyExportRow,
  type PrivacyExportTable,
  type PrivacyFailure,
  type PrivacyObject,
  type PrivacyRepository,
} from "./privacy-processor.js";

interface ExportLeaseRow extends QueryResultRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly requestedById: string;
  readonly stateVersion: number;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
  readonly availabilityDays: number;
}

interface DeletionLeaseRow extends QueryResultRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly requestedById: string;
  readonly requestedAt: Date;
  readonly stateVersion: number;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
}

interface ObjectRow extends QueryResultRow {
  readonly storageKey: string;
  readonly sizeBytes: string;
  readonly sha256: string | null;
  readonly mimeType: string | null;
}

const SECRET_EXPORT_FIELDS = [
  "accessTokenCiphertext",
  "accessTokenNonce",
  "accessTokenTag",
  "refreshTokenCiphertext",
  "refreshTokenNonce",
  "refreshTokenTag",
  "wrappedDataKey",
  "credentialCiphertext",
  "credentialNonce",
  "credentialTag",
  "keyVersion",
  "stateHash",
  "pkceVerifierCiphertext",
  "pkceVerifierNonce",
  "pkceVerifierTag",
  "pkceVerifierKeyVersion",
  "providerStateCiphertext",
  "providerStateNonce",
  "providerStateTag",
  "providerStateKeyVersion",
  "rawPayloadCiphertext",
  "rawPayloadNonce",
  "rawPayloadTag",
  "rawPayloadKeyVersion",
] as const;

const EXPORT_TABLE_SET = new Set<string>(PRIVACY_EXPORT_TABLES);

function tableIdentifier(table: PrivacyExportTable): string {
  if (!EXPORT_TABLE_SET.has(table)) {
    throw new Error("Privacy export table is not allowlisted");
  }
  return `"${table}"`;
}

function size(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error("Database returned an invalid object size");
  }
  return parsed;
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction failure.
  }
}

export class PostgresPrivacyProcessingRepository implements PrivacyRepository {
  public constructor(private readonly database: Pool) {}

  public async applyRetentionBatch(limit: number): Promise<number> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const policies = await client.query<
        {
          readonly workspaceId: string;
          readonly rawPayloadDays: number;
          readonly commentRetentionDays: number;
          readonly analyticsRetentionDays: number;
          readonly aiPayloadDays: number;
          readonly notificationDays: number;
          readonly auditDays: number;
          readonly outboxDays: number;
        } & QueryResultRow
      >(
        `
          SELECT "workspaceId"::text AS "workspaceId", "rawPayloadDays",
            "commentRetentionDays", "analyticsRetentionDays", "aiPayloadDays",
            "notificationDays", "auditDays", "outboxDays"
          FROM "workspace_retention_policies"
          WHERE "lastAppliedAt" IS NULL OR "lastAppliedAt" <= NOW() - INTERVAL '1 hour'
          ORDER BY "lastAppliedAt" ASC NULLS FIRST, "workspaceId" ASC
          FOR UPDATE SKIP LOCKED
          LIMIT $1
        `,
        [limit],
      );
      for (const policy of policies.rows) {
        await client.query(
          `
            UPDATE "webhook_events"
            SET "rawPayload" = NULL, "rawPayloadCiphertext" = NULL,
              "rawPayloadNonce" = NULL, "rawPayloadTag" = NULL,
              "rawPayloadKeyVersion" = NULL
            WHERE "workspaceId" = $1::uuid
              AND "receivedAt" < NOW() - ($2::integer * INTERVAL '1 day')
              AND ("rawPayload" IS NOT NULL OR "rawPayloadCiphertext" IS NOT NULL)
          `,
          [policy.workspaceId, policy.rawPayloadDays],
        );
        await client.query(
          `
            UPDATE "comments"
            SET "rawPlatformPayload" = NULL, "updatedAt" = NOW()
            WHERE "workspaceId" = $1::uuid
              AND "createdAt" < NOW() - ($2::integer * INTERVAL '1 day')
              AND "rawPlatformPayload" IS NOT NULL
          `,
          [policy.workspaceId, policy.rawPayloadDays],
        );
        await client.query(
          `
            UPDATE "comments"
            SET "platformCommentId" = 'retained:' || "id"::text,
              "authorPlatformId" = 'retained:' || "id"::text,
              "authorName" = '[removed by retention]',
              "text" = '[removed by retention]', "rawPlatformPayload" = NULL,
              "status" = 'DELETED', "deletedAt" = COALESCE("deletedAt", NOW()),
              "updatedAt" = NOW()
            WHERE "workspaceId" = $1::uuid
              AND "publishedAt" < NOW() - ($2::integer * INTERVAL '1 day')
              AND "authorPlatformId" NOT LIKE 'retained:%'
          `,
          [policy.workspaceId, policy.commentRetentionDays],
        );
        await client.query(
          `
            UPDATE "ai_analyses"
            SET "inputSnapshot" = '{}'::jsonb, "brandPolicy" = '{}'::jsonb,
              "output" = NULL, "providerRequestId" = NULL, "updatedAt" = NOW()
            WHERE "workspaceId" = $1::uuid
              AND "createdAt" < NOW() - ($2::integer * INTERVAL '1 day')
              AND "status" IN ('COMPLETED', 'INVALID_OUTPUT', 'FAILED')
              AND ("inputSnapshot" <> '{}'::jsonb OR "brandPolicy" <> '{}'::jsonb
                OR "output" IS NOT NULL OR "providerRequestId" IS NOT NULL)
          `,
          [policy.workspaceId, policy.aiPayloadDays],
        );
        await client.query(
          `
            UPDATE "ai_tool_requests"
            SET "arguments" = '{"redactedByRetention":true}'::jsonb
            WHERE "workspaceId" = $1::uuid
              AND "createdAt" < NOW() - ($2::integer * INTERVAL '1 day')
              AND "arguments" <> '{"redactedByRetention":true}'::jsonb
          `,
          [policy.workspaceId, policy.aiPayloadDays],
        );
        await client.query(
          `
            UPDATE "moderation_actions"
            SET "requestedPayload" = '{}'::jsonb, "providerResult" = NULL,
              "updatedAt" = NOW()
            WHERE "workspaceId" = $1::uuid
              AND "createdAt" < NOW() - ($2::integer * INTERVAL '1 day')
              AND ("requestedPayload" <> '{}'::jsonb OR "providerResult" IS NOT NULL)
          `,
          [policy.workspaceId, policy.aiPayloadDays],
        );
        await client.query(
          `
            UPDATE "analytics_snapshots" SET "rawPayload" = NULL
            WHERE "workspaceId" = $1::uuid
              AND "observedAt" < NOW() - ($2::integer * INTERVAL '1 day')
              AND "rawPayload" IS NOT NULL
          `,
          [policy.workspaceId, policy.rawPayloadDays],
        );
        await client.query(
          `DELETE FROM "analytics_snapshots" WHERE "workspaceId" = $1::uuid AND "observedAt" < NOW() - ($2::integer * INTERVAL '1 day')`,
          [policy.workspaceId, policy.analyticsRetentionDays],
        );
        await client.query(
          `DELETE FROM "notifications" WHERE "workspaceId" = $1::uuid AND "createdAt" < NOW() - ($2::integer * INTERVAL '1 day')`,
          [policy.workspaceId, policy.notificationDays],
        );
        await client.query(
          `DELETE FROM "moderation_bulk_previews" WHERE "workspaceId" = $1::uuid AND "expiresAt" < NOW() - INTERVAL '1 day'`,
          [policy.workspaceId],
        );
        await client.query(
          `DELETE FROM "audit_logs" WHERE "workspaceId" = $1::uuid AND "occurredAt" < NOW() - ($2::integer * INTERVAL '1 day')`,
          [policy.workspaceId, policy.auditDays],
        );
        await client.query(
          `
            DELETE FROM "outbox_events"
            WHERE "workspaceId" = $1::uuid
              AND "createdAt" < NOW() - ($2::integer * INTERVAL '1 day')
              AND "status" IN ('PUBLISHED', 'FAILED', 'DEAD_LETTER')
          `,
          [policy.workspaceId, policy.outboxDays],
        );
        await client.query(
          `UPDATE "workspace_retention_policies" SET "lastAppliedAt" = NOW(), "updatedAt" = NOW() WHERE "workspaceId" = $1::uuid`,
          [policy.workspaceId],
        );
      }
      await client.query("COMMIT");
      return policies.rows.length;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async listExpiredExports(
    limit: number,
  ): Promise<readonly ExpiredPrivacyExport[]> {
    const result = await this.database.query<
      ExpiredPrivacyExport & QueryResultRow
    >(
      `
        SELECT "id"::text AS "id", "workspaceId"::text AS "workspaceId", "objectKey"
        FROM "privacy_exports"
        WHERE "status" = 'READY' AND "expiresAt" <= NOW() AND "objectKey" IS NOT NULL
        ORDER BY "expiresAt" ASC, "id" ASC
        LIMIT $1
      `,
      [limit],
    );
    return result.rows;
  }

  public async markExportExpired(
    exportId: string,
    objectKey: string,
  ): Promise<boolean> {
    const result = await this.database.query(
      `
        UPDATE "privacy_exports"
        SET "status" = 'EXPIRED', "objectKey" = NULL, "updatedAt" = NOW()
        WHERE "id" = $1::uuid AND "status" = 'READY' AND "objectKey" = $2
          AND "expiresAt" <= NOW()
      `,
      [exportId, objectKey],
    );
    return result.rowCount === 1;
  }

  public async claimExports(
    _workerId: string,
    limit: number,
    staleAfterMs: number,
  ): Promise<readonly PrivacyExportLease[]> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query<ExportLeaseRow>(
        `
          WITH candidates AS (
            SELECT export."id"
            FROM "privacy_exports" AS export
            WHERE (
              export."status" = 'QUEUED'
              OR (
                export."status" = 'PROCESSING'
                AND export."processingStartedAt" < NOW() - ($2::integer * INTERVAL '1 millisecond')
              )
            )
              AND COALESCE(export."nextAttemptAt", export."createdAt") <= NOW()
              AND export."attemptCount" < export."maxAttempts"
            ORDER BY COALESCE(export."nextAttemptAt", export."createdAt"), export."id"
            FOR UPDATE SKIP LOCKED
            LIMIT $1
          )
          UPDATE "privacy_exports" AS export
          SET "status" = 'PROCESSING', "stateVersion" = export."stateVersion" + 1,
            "attemptCount" = export."attemptCount" + 1,
            "processingStartedAt" = NOW(), "nextAttemptAt" = NULL,
            "errorCode" = NULL, "errorMessage" = NULL, "updatedAt" = NOW()
          FROM candidates
          WHERE export."id" = candidates."id"
          RETURNING export."id"::text AS "id", export."workspaceId"::text AS "workspaceId",
            export."requestedById"::text AS "requestedById", export."stateVersion",
            export."attemptCount" AS "attemptNumber", export."maxAttempts",
            COALESCE((
              SELECT policy."exportAvailabilityDays"
              FROM "workspace_retention_policies" AS policy
              WHERE policy."workspaceId" = export."workspaceId"
            ), 7) AS "availabilityDays"
        `,
        [limit, staleAfterMs],
      );
      await client.query("COMMIT");
      return result.rows;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async loadExportHeader(
    lease: PrivacyExportLease,
  ): Promise<PrivacyExportHeader> {
    const workspace = await this.database.query<
      { readonly data: Readonly<Record<string, unknown>> } & QueryResultRow
    >(
      `
        SELECT jsonb_build_object(
          'id', workspace."id", 'slug', workspace."slug", 'name', workspace."name",
          'defaultTimezone', workspace."defaultTimezone",
          'moderationMode', workspace."moderationMode", 'createdAt', workspace."createdAt",
          'updatedAt', workspace."updatedAt"
        ) AS "data"
        FROM "workspaces" AS workspace WHERE workspace."id" = $1::uuid
      `,
      [lease.workspaceId],
    );
    const members = await this.database.query<
      { readonly data: Readonly<Record<string, unknown>> } & QueryResultRow
    >(
      `
        SELECT jsonb_build_object(
          'id', membership."id", 'role', membership."role", 'status', membership."status",
          'createdAt', membership."createdAt", 'updatedAt', membership."updatedAt",
          'user', jsonb_build_object('id', user_account."id", 'email', user_account."email",
            'displayName', user_account."displayName", 'status', user_account."status")
        ) AS "data"
        FROM "workspace_members" AS membership
        INNER JOIN "users" AS user_account ON user_account."id" = membership."userId"
        WHERE membership."workspaceId" = $1::uuid
        ORDER BY membership."id"
      `,
      [lease.workspaceId],
    );
    const policy = await this.database.query<
      { readonly data: Readonly<Record<string, unknown>> } & QueryResultRow
    >(
      `
        SELECT (to_jsonb(policy) - ARRAY['updatedById']::text[]) AS "data"
        FROM "workspace_retention_policies" AS policy
        WHERE policy."workspaceId" = $1::uuid
      `,
      [lease.workspaceId],
    );
    const workspaceData = workspace.rows[0]?.data;
    if (workspaceData === undefined) {
      throw new Error("Privacy export workspace no longer exists");
    }
    return {
      workspace: workspaceData,
      members: members.rows.map((row) => row.data),
      retentionPolicy: policy.rows[0]?.data ?? {},
    };
  }

  public async listExportRows(
    lease: PrivacyExportLease,
    table: PrivacyExportTable,
    afterId: string | null,
    limit: number,
  ): Promise<readonly PrivacyExportRow[]> {
    const result = await this.database.query<PrivacyExportRow & QueryResultRow>(
      `
        SELECT source."id"::text AS "cursor",
          (to_jsonb(source) - $4::text[])::text AS "dataJson"
        FROM ${tableIdentifier(table)} AS source
        WHERE source."workspaceId" = $1::uuid
          AND ($2::uuid IS NULL OR source."id" > $2::uuid)
        ORDER BY source."id" ASC
        LIMIT $3
      `,
      [lease.workspaceId, afterId, limit, SECRET_EXPORT_FIELDS],
    );
    return result.rows;
  }

  public async listWorkspaceObjects(
    workspaceId: string,
    includePrivacyExports: boolean,
  ): Promise<readonly PrivacyObject[]> {
    const result = await this.database.query<ObjectRow>(
      `
        SELECT DISTINCT ON (objects."storageKey") objects."storageKey",
          objects."sizeBytes"::text AS "sizeBytes", objects."sha256", objects."mimeType"
        FROM (
          SELECT asset."storageKey", asset."sizeBytes", asset."sha256",
            asset."detectedMimeType" AS "mimeType"
          FROM "media_assets" AS asset
          WHERE asset."workspaceId" = $1::uuid AND asset."sizeBytes" IS NOT NULL
          UNION ALL
          SELECT variant."storageKey", variant."sizeBytes", variant."sha256", variant."mimeType"
          FROM "media_variants" AS variant
          WHERE variant."workspaceId" = $1::uuid AND variant."storageKey" IS NOT NULL
            AND variant."sizeBytes" IS NOT NULL
          UNION ALL
          SELECT export."objectKey", export."sizeBytes", export."sha256", 'application/gzip'
          FROM "privacy_exports" AS export
          WHERE $2::boolean AND export."workspaceId" = $1::uuid
            AND export."objectKey" IS NOT NULL AND export."sizeBytes" IS NOT NULL
        ) AS objects
        WHERE objects."storageKey" IS NOT NULL
        ORDER BY objects."storageKey"
      `,
      [workspaceId, includePrivacyExports],
    );
    return result.rows.map((row) => ({
      storageKey: row.storageKey,
      sizeBytes: size(row.sizeBytes),
      sha256: row.sha256,
      mimeType: row.mimeType,
    }));
  }

  public async completeExport(
    lease: PrivacyExportLease,
    result: {
      readonly objectKey: string;
      readonly sha256: string;
      readonly sizeBytes: number;
      readonly manifest: Readonly<Record<string, unknown>>;
      readonly expiresAt: Date;
    },
  ): Promise<boolean> {
    const completed = await this.database.query(
      `
        UPDATE "privacy_exports"
        SET "status" = 'READY', "objectKey" = $4, "sha256" = $5,
          "sizeBytes" = $6::bigint, "manifest" = $7::jsonb, "expiresAt" = $8,
          "completedAt" = NOW(), "processingStartedAt" = NULL,
          "errorCode" = NULL, "errorMessage" = NULL, "updatedAt" = NOW()
        WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
          AND "stateVersion" = $3 AND "status" = 'PROCESSING'
      `,
      [
        lease.id,
        lease.workspaceId,
        lease.stateVersion,
        result.objectKey,
        result.sha256,
        result.sizeBytes,
        JSON.stringify(result.manifest),
        result.expiresAt,
      ],
    );
    return completed.rowCount === 1;
  }

  public async failExport(
    lease: PrivacyExportLease,
    failure: PrivacyFailure,
  ): Promise<boolean> {
    const result = await this.database.query(
      `
        UPDATE "privacy_exports"
        SET "status" = $4::"PrivacyExportStatus", "nextAttemptAt" = $5,
          "processingStartedAt" = NULL, "errorCode" = $6,
          "errorMessage" = $7, "updatedAt" = NOW()
        WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
          AND "stateVersion" = $3 AND "status" = 'PROCESSING'
      `,
      [
        lease.id,
        lease.workspaceId,
        lease.stateVersion,
        failure.retry ? "QUEUED" : "FAILED",
        failure.retryAt,
        failure.category,
        failure.safeMessage,
      ],
    );
    return result.rowCount === 1;
  }

  public async claimDeletions(
    _workerId: string,
    limit: number,
    staleAfterMs: number,
  ): Promise<readonly PrivacyDeletionLease[]> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query<DeletionLeaseRow>(
        `
          WITH candidates AS (
            SELECT deletion."id"
            FROM "workspace_deletion_requests" AS deletion
            WHERE (
              deletion."status" = 'PENDING'
              OR (
                deletion."status" = 'PROCESSING'
                AND deletion."processingStartedAt" < NOW() - ($2::integer * INTERVAL '1 millisecond')
              )
            )
              AND deletion."scheduledFor" <= NOW()
              AND COALESCE(deletion."nextAttemptAt", deletion."scheduledFor") <= NOW()
              AND deletion."attemptCount" < deletion."maxAttempts"
            ORDER BY COALESCE(deletion."nextAttemptAt", deletion."scheduledFor"), deletion."id"
            FOR UPDATE SKIP LOCKED
            LIMIT $1
          )
          UPDATE "workspace_deletion_requests" AS deletion
          SET "status" = 'PROCESSING', "stateVersion" = deletion."stateVersion" + 1,
            "attemptCount" = deletion."attemptCount" + 1,
            "processingStartedAt" = NOW(), "nextAttemptAt" = NULL,
            "lastError" = NULL, "updatedAt" = NOW()
          FROM candidates
          WHERE deletion."id" = candidates."id"
          RETURNING deletion."id"::text AS "id",
            deletion."workspaceId"::text AS "workspaceId",
            deletion."requestedById"::text AS "requestedById",
            deletion."createdAt" AS "requestedAt", deletion."stateVersion",
            deletion."attemptCount" AS "attemptNumber", deletion."maxAttempts"
        `,
        [limit, staleAfterMs],
      );
      if (result.rows.length > 0) {
        await client.query(
          `UPDATE "workspaces" SET "deletionStartedAt" = NOW(), "updatedAt" = NOW() WHERE "id" = ANY($1::uuid[])`,
          [result.rows.map((row) => row.workspaceId)],
        );
      }
      await client.query("COMMIT");
      return result.rows;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async listCredentialAccountIds(
    workspaceId: string,
  ): Promise<readonly string[]> {
    const result = await this.database.query<
      { readonly accountId: string } & QueryResultRow
    >(
      `
        SELECT credential."socialAccountId"::text AS "accountId"
        FROM "oauth_credentials" AS credential
        WHERE credential."workspaceId" = $1::uuid AND credential."revokedAt" IS NULL
        ORDER BY credential."socialAccountId"
      `,
      [workspaceId],
    );
    return result.rows.map((row) => row.accountId);
  }

  public async completeDeletion(
    lease: PrivacyDeletionLease,
    deletedObjectCount: number,
  ): Promise<boolean> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query<
        { readonly backupMaximumDays: number } & QueryResultRow
      >(
        `
          SELECT COALESCE(policy."backupMaximumDays", 35) AS "backupMaximumDays"
          FROM "workspace_deletion_requests" AS deletion
          LEFT JOIN "workspace_retention_policies" AS policy
            ON policy."workspaceId" = deletion."workspaceId"
          WHERE deletion."id" = $1::uuid AND deletion."workspaceId" = $2::uuid
            AND deletion."stateVersion" = $3 AND deletion."status" = 'PROCESSING'
          FOR UPDATE OF deletion
        `,
        [lease.id, lease.workspaceId, lease.stateVersion],
      );
      const locked = current.rows[0];
      if (locked === undefined) {
        await client.query("ROLLBACK");
        return false;
      }
      const deletionCounts: Record<string, number> = {};
      for (const table of PRIVACY_EXPORT_TABLES) {
        const countResult = await client.query<
          { readonly count: string } & QueryResultRow
        >(
          `SELECT COUNT(*)::text AS "count" FROM ${tableIdentifier(table)} WHERE "workspaceId" = $1::uuid`,
          [lease.workspaceId],
        );
        deletionCounts[table] = Number(countResult.rows[0]?.count ?? "0");
      }
      for (const table of [
        "workspace_members",
        "workspace_retention_policies",
        "privacy_exports",
        "workspace_deletion_requests",
      ] as const) {
        const countResult = await client.query<
          { readonly count: string } & QueryResultRow
        >(
          `SELECT COUNT(*)::text AS "count" FROM "${table}" WHERE "workspaceId" = $1::uuid`,
          [lease.workspaceId],
        );
        deletionCounts[table] = Number(countResult.rows[0]?.count ?? "0");
      }
      const completedAt = new Date();
      const backupExpiryExpectedAt = new Date(
        completedAt.getTime() + locked.backupMaximumDays * 86_400_000,
      );
      const workspaceIdHash = createHash("sha256")
        .update(lease.workspaceId)
        .digest("hex");
      const receiptMaterial = JSON.stringify({
        workspaceIdHash,
        requestId: lease.id,
        requestedAt: lease.requestedAt.toISOString(),
        completedAt: completedAt.toISOString(),
        backupExpiryExpectedAt: backupExpiryExpectedAt.toISOString(),
        deletedObjectCount,
        deletionCounts,
      });
      const receiptHash = createHash("sha256")
        .update(receiptMaterial)
        .digest("hex");
      await client.query(
        `
          INSERT INTO "privacy_deletion_receipts" (
            "id", "workspaceIdHash", "requestId", "requestedAt", "completedAt",
            "backupExpiryExpectedAt", "deletedObjectCount", "deletionCounts", "receiptHash"
          ) VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6, $7, $8::jsonb, $9)
        `,
        [
          randomUUID(),
          workspaceIdHash,
          lease.id,
          lease.requestedAt,
          completedAt,
          backupExpiryExpectedAt,
          deletedObjectCount,
          JSON.stringify(deletionCounts),
          receiptHash,
        ],
      );
      const deleted = await client.query(
        `DELETE FROM "workspaces" WHERE "id" = $1::uuid`,
        [lease.workspaceId],
      );
      if (deleted.rowCount !== 1) {
        throw new Error("Workspace deletion did not remove one workspace");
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

  public async failDeletion(
    lease: PrivacyDeletionLease,
    failure: PrivacyFailure,
  ): Promise<boolean> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `
          UPDATE "workspace_deletion_requests"
          SET "status" = $4::"WorkspaceDeletionStatus", "nextAttemptAt" = $5,
            "processingStartedAt" = NULL, "lastError" = $6, "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
            AND "stateVersion" = $3 AND "status" = 'PROCESSING'
        `,
        [
          lease.id,
          lease.workspaceId,
          lease.stateVersion,
          failure.retry ? "PENDING" : "FAILED",
          failure.retryAt,
          failure.safeMessage,
        ],
      );
      if (result.rowCount === 1) {
        await client.query(
          `UPDATE "workspaces" SET "deletionStartedAt" = NULL, "updatedAt" = NOW() WHERE "id" = $1::uuid`,
          [lease.workspaceId],
        );
      }
      await client.query("COMMIT");
      return result.rowCount === 1;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
