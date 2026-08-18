import { randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import { DomainError } from "@social-man/shared";

import type {
  MediaAssetView,
  MediaRepository,
  MediaUploadRecord,
} from "./media-routes.js";
import type { WorkspaceActor } from "./workspace-routes.js";

interface MediaRow extends QueryResultRow {
  readonly id: string;
  readonly kind: string;
  readonly state: string;
  readonly originalName: string;
  readonly storageKey: string;
  readonly declaredMimeType: string | null;
  readonly detectedMimeType: string | null;
  readonly declaredSizeBytes: string | null;
  readonly sizeBytes: string | null;
  readonly sha256: string | null;
  readonly probeData: unknown;
  readonly rejectionReason: string | null;
  readonly uploadExpiresAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

function kind(value: string): MediaAssetView["kind"] {
  if (value === "IMAGE" || value === "VIDEO") return value;
  throw new Error("Database returned an unsupported media kind");
}

function state(value: string): MediaAssetView["state"] {
  switch (value) {
    case "UPLOADING":
    case "QUARANTINED":
    case "INSPECTING":
    case "READY":
    case "REJECTED":
    case "DELETED":
      return value;
    default:
      throw new Error("Database returned an unsupported media state");
  }
}

function safeNumber(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error("Database returned an invalid media size");
  }
  return parsed;
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Database returned invalid media probe data");
  }
  return value as Readonly<Record<string, unknown>>;
}

function view(row: MediaRow): MediaAssetView {
  return {
    id: row.id,
    kind: kind(row.kind),
    state: state(row.state),
    originalName: row.originalName,
    declaredMimeType: row.declaredMimeType,
    detectedMimeType: row.detectedMimeType,
    sizeBytes: safeNumber(row.sizeBytes),
    sha256: row.sha256,
    probeData: record(row.probeData),
    rejectionReason: row.rejectionReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function upload(row: MediaRow): MediaUploadRecord {
  const expiresAt = row.uploadExpiresAt;
  const declaredSizeBytes = safeNumber(row.declaredSizeBytes);
  const declaredMimeType = row.declaredMimeType;
  if (
    expiresAt === null ||
    declaredSizeBytes === null ||
    (declaredMimeType !== "video/mp4" &&
      declaredMimeType !== "video/quicktime" &&
      declaredMimeType !== "video/webm" &&
      declaredMimeType !== "image/jpeg" &&
      declaredMimeType !== "image/png" &&
      declaredMimeType !== "image/webp")
  ) {
    throw new Error("Database returned an incomplete media upload record");
  }
  return {
    asset: view(row),
    storageKey: row.storageKey,
    uploadExpiresAt: expiresAt,
    declaredSizeBytes,
    declaredMimeType,
  };
}

const mediaSelection = `
  asset."id"::text AS "id", asset."kind"::text AS "kind", asset."state"::text AS "state",
  asset."originalName", asset."storageKey", asset."declaredMimeType", asset."detectedMimeType",
  asset."declaredSizeBytes"::text AS "declaredSizeBytes", asset."sizeBytes"::text AS "sizeBytes",
  asset."sha256", asset."probeData", asset."rejectionReason", asset."uploadExpiresAt",
  asset."createdAt", asset."updatedAt"
`;

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction error.
  }
}

export class PostgresMediaRepository implements MediaRepository {
  public constructor(private readonly database: Pool) {}

  public async createUpload(
    actor: WorkspaceActor,
    input: {
      readonly originalName: string;
      readonly contentType:
        | "video/mp4"
        | "video/quicktime"
        | "video/webm"
        | "image/jpeg"
        | "image/png"
        | "image/webp";
      readonly kind: "IMAGE" | "VIDEO";
      readonly sizeBytes: number;
      readonly expiresAt: Date;
      readonly correlationId: string;
    },
  ): Promise<MediaUploadRecord> {
    return this.withContext(actor, "write", async (client) => {
      const id = randomUUID();
      const storageKey = `workspaces/${actor.workspaceId}/media/${id}/original`;
      const result = await client.query<MediaRow>(
        `
          INSERT INTO "media_assets" (
            "id", "workspaceId", "uploadedById", "kind", "state", "originalName",
            "storageKey", "declaredMimeType", "declaredSizeBytes", "uploadExpiresAt", "updatedAt"
          ) VALUES (
            $1::uuid, $2::uuid, $3::uuid, $4::"MediaKind", 'UPLOADING', $5,
            $6, $7, $8::bigint, $9, NOW()
          )
          RETURNING ${mediaSelection.replaceAll("asset.", "")}
        `,
        [
          id,
          actor.workspaceId,
          actor.userId,
          input.kind,
          input.originalName,
          storageKey,
          input.contentType,
          input.sizeBytes,
          input.expiresAt,
        ],
      );
      await client.query(
        `
          INSERT INTO "audit_logs" (
            "id", "workspaceId", "actorUserId", "actorType", "action", "resourceType",
            "resourceId", "correlationId", "reason", "metadata"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'USER', 'media.upload_started', 'media_asset',
            $4, $5, 'Direct object-storage upload session created', $6::jsonb)
        `,
        [
          randomUUID(),
          actor.workspaceId,
          actor.userId,
          id,
          input.correlationId,
          JSON.stringify({
            contentType: input.contentType,
            sizeBytes: input.sizeBytes,
          }),
        ],
      );
      const row = result.rows[0];
      if (row === undefined)
        throw new Error("Media upload insert returned no row");
      return upload(row);
    });
  }

  public async getUpload(
    actor: WorkspaceActor,
    mediaAssetId: string,
  ): Promise<MediaUploadRecord> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<MediaRow>(
        `SELECT ${mediaSelection} FROM "media_assets" AS asset WHERE asset."id" = $1::uuid`,
        [mediaAssetId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new DomainError("VALIDATION_ERROR", "Media asset not found");
      }
      return upload(row);
    });
  }

  public async completeUpload(
    actor: WorkspaceActor,
    input: {
      readonly mediaAssetId: string;
      readonly head: {
        readonly sizeBytes: number;
        readonly contentType: string | null;
        readonly etag: string | null;
        readonly metadata: Readonly<Record<string, string>>;
      };
      readonly correlationId: string;
    },
  ): Promise<MediaAssetView> {
    return this.withContext(actor, "write", async (client) => {
      const updated = await client.query<MediaRow>(
        `
          UPDATE "media_assets" AS asset
          SET "state" = 'QUARANTINED', "uploadedAt" = NOW(), "nextAttemptAt" = NOW(),
            "lastErrorCategory" = NULL, "lastErrorMessage" = NULL, "updatedAt" = NOW()
          WHERE asset."id" = $1::uuid AND asset."state" = 'UPLOADING'
            AND asset."uploadExpiresAt" >= NOW()
            AND asset."declaredSizeBytes" = $2::bigint
            AND asset."declaredMimeType" = $3
          RETURNING ${mediaSelection.replaceAll("asset.", "")}
        `,
        [input.mediaAssetId, input.head.sizeBytes, input.head.contentType],
      );
      const row = updated.rows[0];
      if (row === undefined) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Media upload is expired, mismatched, or no longer pending",
        );
      }
      await client.query(
        `
          INSERT INTO "outbox_events" (
            "id", "workspaceId", "name", "schemaVersion", "aggregateType", "aggregateId",
            "correlationId", "payload"
          ) VALUES ($1::uuid, $2::uuid, 'media.uploaded', 1, 'media_asset', $3::uuid, $4, $5::jsonb)
        `,
        [
          randomUUID(),
          actor.workspaceId,
          input.mediaAssetId,
          input.correlationId,
          JSON.stringify({ mediaAssetId: input.mediaAssetId }),
        ],
      );
      return view(row);
    });
  }

  public async listMedia(
    actor: WorkspaceActor,
    limit: number,
  ): Promise<readonly MediaAssetView[]> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<MediaRow>(
        `SELECT ${mediaSelection} FROM "media_assets" AS asset ORDER BY asset."createdAt" DESC, asset."id" DESC LIMIT $1`,
        [limit],
      );
      return result.rows.map(view);
    });
  }

  public async getMedia(
    actor: WorkspaceActor,
    mediaAssetId: string,
  ): Promise<MediaAssetView> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<MediaRow>(
        `SELECT ${mediaSelection} FROM "media_assets" AS asset WHERE asset."id" = $1::uuid`,
        [mediaAssetId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new DomainError("VALIDATION_ERROR", "Media asset not found");
      }
      return view(row);
    });
  }

  private async withContext<Result>(
    actor: WorkspaceActor,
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
