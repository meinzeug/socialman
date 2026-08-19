import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import { DomainError } from "@social-man/shared";

import type {
  AccountSummary,
  AIAnalysisRequestView,
  BulkModerationAction,
  BulkModerationPreviewItem,
  BulkModerationPreviewView,
  BulkModerationResultItem,
  BrandProfileInput,
  BrandSummary,
  CapabilitySummary,
  ClaimedBulkModerationPreview,
  CommentAnalysisView,
  CommentFilters,
  CommentView,
  ContentKind,
  ContentVariantView,
  ContentView,
  CreateContentInput,
  DashboardView,
  PublishingJobView,
  PublishingTargetCommandInput,
  PublishingTargetView,
  ModerationActionView,
  RequestPublishInput,
  UpdateContentInput,
  WorkspaceActor,
  WorkspaceRepository,
} from "./workspace-routes.js";

interface BrandRow extends QueryResultRow {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly language: string;
  readonly tone: string;
  readonly doSay: unknown;
  readonly dontSay: unknown;
  readonly systemPrompt: string | null;
  readonly responseExamples: unknown;
}

interface AccountRow extends QueryResultRow {
  readonly id: string;
  readonly brandId: string;
  readonly platform: string;
  readonly platformDisplayName: string;
  readonly displayName: string;
  readonly username: string | null;
  readonly accountType: string;
  readonly status: string;
  readonly grantedScopes: string[];
  readonly tokenStatus: AccountSummary["tokenStatus"];
  readonly tokenStatusReason: string | null;
  readonly accessExpiresAt: Date | null;
  readonly lastSyncedAt: Date | null;
  readonly commentLastSyncedAt: Date | null;
  readonly commentLastFullSyncedAt: Date | null;
  readonly commentNextSyncAt: Date | null;
  readonly commentSyncFailureCount: number | null;
  readonly commentSyncError: string | null;
  readonly analyticsLastSyncedAt: Date | null;
  readonly analyticsNextSyncAt: Date | null;
  readonly analyticsSyncFailureCount: number | null;
  readonly analyticsSyncError: string | null;
}

interface CapabilityRow extends QueryResultRow {
  readonly socialAccountId: string;
  readonly key: string;
  readonly status: string;
  readonly available: boolean;
  readonly reason: string | null;
}

interface ContentRow extends QueryResultRow {
  readonly id: string;
  readonly brandId: string;
  readonly brandName: string;
  readonly sourceMediaId: string | null;
  readonly status: string;
  readonly title: string | null;
  readonly text: string;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

interface ContentVariantRow extends QueryResultRow {
  readonly id: string;
  readonly contentItemId: string;
  readonly socialAccountId: string;
  readonly thumbnailMediaId: string | null;
  readonly accountDisplayName: string;
  readonly platform: string;
  readonly kind: string;
  readonly title: string | null;
  readonly text: string;
  readonly platformFields: unknown;
  readonly version: number;
}

interface PublishingJobRow extends QueryResultRow {
  readonly id: string;
  readonly contentItemId: string;
  readonly status: string;
  readonly scheduledAt: Date | null;
  readonly requestedZone: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

interface PublishingTargetRow extends QueryResultRow {
  readonly id: string;
  readonly publishingJobId: string;
  readonly socialAccountId: string;
  readonly accountDisplayName: string;
  readonly platform: string;
  readonly status: string;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly lastErrorCategory: string | null;
  readonly lastErrorMessage: string | null;
  readonly publishedAt: Date | null;
}

interface PublishingTargetCommandRow extends QueryResultRow {
  readonly publishingJobId: string;
  readonly status: string;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly lastErrorCategory: string | null;
  readonly lastErrorMessage: string | null;
  readonly accountStatus: string;
}

interface PublishingAggregateRow extends QueryResultRow {
  readonly total: string;
  readonly published: string;
  readonly failed: string;
  readonly cancelled: string;
  readonly retrying: string;
  readonly queued: string;
  readonly active: string;
}

interface PublishingCommandReplayRow extends QueryResultRow {
  readonly action: string;
  readonly resourceId: string | null;
  readonly publishingJobId: string | null;
}

interface DashboardRow extends QueryResultRow {
  readonly connectedAccounts: string;
  readonly postsToday: string;
  readonly scheduledPosts: string;
  readonly failedPublishingTargets: string;
  readonly newComments: string;
  readonly unansweredComments: string;
  readonly moderationQueue: string;
  readonly accountProblems: string;
  readonly unreadNotifications: string;
}

interface CommentRow extends QueryResultRow {
  readonly id: string;
  readonly platformCommentId: string;
  readonly socialAccountId: string;
  readonly accountDisplayName: string;
  readonly platform: string;
  readonly platformPostId: string | null;
  readonly authorName: string;
  readonly authorPlatformId: string;
  readonly text: string;
  readonly publishedAt: Date;
  readonly likeCount: number | null;
  readonly status: string;
  readonly answered: boolean;
  readonly manuallyFlagged: boolean;
  readonly needsReview: boolean;
  readonly canReply: boolean;
  readonly canHide: boolean;
  readonly canDelete: boolean;
  readonly classifications: string[] | null;
  readonly sentiment: string | null;
  readonly confidence: number | null;
  readonly toxicity: number | null;
  readonly spamProbability: number | null;
  readonly recommendedAction: string | null;
  readonly suggestedReply: string | null;
  readonly analysisModel: string | null;
  readonly analysisCompletedAt: Date | null;
}

interface ModerationActionRow extends QueryResultRow {
  readonly id: string;
  readonly commentId: string;
  readonly action: "IGNORE" | "REPLY" | "FLAG" | "HIDE" | "DELETE";
  readonly status: string;
  readonly reason: string;
  readonly createdAt: Date;
}

type TransactionMode = "read" | "write";

function parseContentKind(value: string): ContentKind {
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

function parseContentStatus(value: string): ContentView["status"] {
  switch (value) {
    case "DRAFT":
    case "READY":
    case "SCHEDULED":
    case "ARCHIVED":
      return value;
    default:
      throw new Error("Database returned an unknown content status");
  }
}

function parseAccountStatus(value: string): AccountSummary["status"] {
  switch (value) {
    case "CONNECTING":
    case "ACTIVE":
    case "DEGRADED":
    case "REAUTHORIZATION_REQUIRED":
    case "REVOKED":
    case "DISCONNECTED":
      return value;
    default:
      throw new Error("Database returned an unknown account status");
  }
}

function parseCapabilityStatus(value: string): CapabilitySummary["status"] {
  switch (value) {
    case "SUPPORTED":
    case "RESTRICTED":
    case "UNSUPPORTED":
    case "UNKNOWN":
      return value;
    default:
      throw new Error("Database returned an unknown capability status");
  }
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Database returned invalid platform fields");
  }
  return value as Readonly<Record<string, unknown>>;
}

function stringList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) {
    throw new Error(`Database returned invalid ${field}`);
  }
  const result: string[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== "string") {
      throw new Error(`Database returned invalid ${field}`);
    }
    result.push(item);
  }
  return result;
}

function bulkAction(value: string): BulkModerationAction {
  switch (value) {
    case "IGNORE":
    case "FLAG":
    case "HIDE":
    case "DELETE":
    case "ANALYZE":
      return value;
    default:
      throw new Error("Database returned an invalid bulk moderation action");
  }
}

function bulkPreviewItems(
  value: unknown,
): readonly BulkModerationPreviewItem[] {
  if (!Array.isArray(value)) {
    throw new Error("Database returned an invalid bulk moderation preview");
  }
  return (value as unknown[]).map((item) => {
    const selected = record(item);
    if (
      typeof selected["commentId"] !== "string" ||
      typeof selected["allowed"] !== "boolean" ||
      (selected["reason"] !== null && typeof selected["reason"] !== "string")
    ) {
      throw new Error(
        "Database returned an invalid bulk moderation preview item",
      );
    }
    return {
      commentId: selected["commentId"],
      allowed: selected["allowed"],
      reason: selected["reason"],
    };
  });
}

function bulkResultItems(value: unknown): readonly BulkModerationResultItem[] {
  if (!Array.isArray(value)) {
    throw new Error("Database returned an invalid bulk moderation result");
  }
  return (value as unknown[]).map((item) => {
    const selected = record(item);
    const status = selected["status"];
    if (
      typeof selected["commentId"] !== "string" ||
      (status !== "QUEUED" &&
        status !== "COMPLETED" &&
        status !== "SKIPPED" &&
        status !== "FAILED") ||
      (selected["resourceId"] !== null &&
        typeof selected["resourceId"] !== "string") ||
      (selected["error"] !== null && typeof selected["error"] !== "string")
    ) {
      throw new Error(
        "Database returned an invalid bulk moderation result item",
      );
    }
    return {
      commentId: selected["commentId"],
      status,
      resourceId: selected["resourceId"],
      error: selected["error"],
    };
  });
}

function mapBrand(row: BrandRow): BrandSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    language: row.language,
    tone: row.tone,
    doSay: stringList(row.doSay, "brand doSay"),
    dontSay: stringList(row.dontSay, "brand dontSay"),
    systemPrompt: row.systemPrompt,
    responseExamples: stringList(
      row.responseExamples,
      "brand responseExamples",
    ),
  };
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function count(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error("Database returned an invalid count");
  }
  return parsed;
}

function mapTarget(row: PublishingTargetRow): PublishingTargetView {
  return {
    id: row.id,
    socialAccountId: row.socialAccountId,
    accountDisplayName: row.accountDisplayName,
    platform: row.platform,
    status: row.status,
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    lastErrorCategory: row.lastErrorCategory,
    lastErrorMessage: row.lastErrorMessage,
    publishedAt: iso(row.publishedAt),
  };
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction error. Broken clients are discarded by pg.
  }
}

export class PostgresWorkspaceRepository implements WorkspaceRepository {
  public constructor(private readonly database: Pool) {}

  public async getDashboard(actor: WorkspaceActor): Promise<DashboardView> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<DashboardRow>(`
        SELECT
          (SELECT COUNT(*) FROM "social_accounts" WHERE "status" = 'ACTIVE')::text AS "connectedAccounts",
          (SELECT COUNT(*) FROM "platform_posts" WHERE "publishedAt" >= date_trunc('day', NOW()))::text AS "postsToday",
          (SELECT COUNT(*) FROM "publishing_targets" WHERE "status" = 'QUEUED' AND "scheduledAt" > NOW())::text AS "scheduledPosts",
          (SELECT COUNT(*) FROM "publishing_targets" WHERE "status" = 'FAILED')::text AS "failedPublishingTargets",
          (SELECT COUNT(*) FROM "comments" WHERE "createdAt" >= NOW() - INTERVAL '24 hours')::text AS "newComments",
          (SELECT COUNT(*) FROM "comments" WHERE "answeredAt" IS NULL AND "deletedAt" IS NULL)::text AS "unansweredComments",
          (SELECT COUNT(*) FROM "moderation_actions" WHERE "status" IN ('REQUESTED', 'APPROVED'))::text AS "moderationQueue",
          (SELECT COUNT(*) FROM "social_accounts" WHERE "status" NOT IN ('ACTIVE', 'DISCONNECTED'))::text AS "accountProblems",
          (SELECT COUNT(*) FROM "notifications" WHERE "status" = 'UNREAD')::text AS "unreadNotifications"
      `);
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("Dashboard query returned no row");
      }
      const jobsResult = await client.query<PublishingJobRow>(`
        SELECT
          "id"::text AS "id",
          "contentItemId"::text AS "contentItemId",
          "status"::text AS "status",
          "scheduledAt",
          "requestedZone",
          "createdAt",
          "updatedAt"
        FROM "publishing_jobs"
        ORDER BY "createdAt" DESC, "id" DESC
        LIMIT 5
      `);
      return {
        connectedAccounts: count(row.connectedAccounts),
        postsToday: count(row.postsToday),
        scheduledPosts: count(row.scheduledPosts),
        failedPublishingTargets: count(row.failedPublishingTargets),
        newComments: count(row.newComments),
        unansweredComments: count(row.unansweredComments),
        moderationQueue: count(row.moderationQueue),
        accountProblems: count(row.accountProblems),
        unreadNotifications: count(row.unreadNotifications),
        recentJobs: await this.mapJobs(client, jobsResult.rows),
      };
    });
  }

  public async listBrands(
    actor: WorkspaceActor,
  ): Promise<readonly BrandSummary[]> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<BrandRow>(`
        SELECT "id"::text AS "id", "name", "description", "language", "tone",
          "doSay", "dontSay", "systemPrompt", "responseExamples"
        FROM "brands"
        ORDER BY "name" ASC, "id" ASC
      `);
      return result.rows.map(mapBrand);
    });
  }

  public async createBrand(
    actor: WorkspaceActor,
    input: BrandProfileInput,
  ): Promise<BrandSummary> {
    return this.withContext(actor, "write", async (client) => {
      const brandId = randomUUID();
      const result = await client.query<BrandRow>(
        `
          INSERT INTO "brands" (
            "id", "workspaceId", "name", "description", "language", "tone",
            "doSay", "dontSay", "systemPrompt", "responseExamples", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::jsonb, $8::jsonb,
            $9, $10::jsonb, NOW())
          ON CONFLICT ("workspaceId", "name") DO NOTHING
          RETURNING "id"::text AS "id", "name", "description", "language", "tone",
            "doSay", "dontSay", "systemPrompt", "responseExamples"
        `,
        [
          brandId,
          actor.workspaceId,
          input.name,
          input.description,
          input.language,
          input.tone,
          JSON.stringify(input.doSay),
          JSON.stringify(input.dontSay),
          input.systemPrompt,
          JSON.stringify(input.responseExamples),
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "A brand with this name already exists",
        );
      }
      await this.insertAudit(client, actor, {
        action: "brand.created",
        resourceType: "brand",
        resourceId: brandId,
        correlationId: input.correlationId,
        metadata: {
          name: input.name,
          language: input.language,
          tone: input.tone,
        },
      });
      return mapBrand(row);
    });
  }

  public async updateBrand(
    actor: WorkspaceActor,
    brandId: string,
    input: BrandProfileInput,
  ): Promise<BrandSummary> {
    return this.withContext(actor, "write", async (client) => {
      const duplicate = await client.query(
        `SELECT 1 FROM "brands" WHERE "name" = $1 AND "id" <> $2::uuid`,
        [input.name, brandId],
      );
      if (duplicate.rowCount !== 0) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "A brand with this name already exists",
        );
      }
      const result = await client.query<BrandRow>(
        `
          UPDATE "brands" SET "name" = $3, "description" = $4,
            "language" = $5, "tone" = $6, "doSay" = $7::jsonb,
            "dontSay" = $8::jsonb, "systemPrompt" = $9,
            "responseExamples" = $10::jsonb, "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
          RETURNING "id"::text AS "id", "name", "description", "language", "tone",
            "doSay", "dontSay", "systemPrompt", "responseExamples"
        `,
        [
          brandId,
          actor.workspaceId,
          input.name,
          input.description,
          input.language,
          input.tone,
          JSON.stringify(input.doSay),
          JSON.stringify(input.dontSay),
          input.systemPrompt,
          JSON.stringify(input.responseExamples),
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new DomainError("VALIDATION_ERROR", "Brand profile not found");
      }
      await this.insertAudit(client, actor, {
        action: "brand.updated",
        resourceType: "brand",
        resourceId: brandId,
        correlationId: input.correlationId,
        metadata: {
          name: input.name,
          language: input.language,
          tone: input.tone,
        },
      });
      return mapBrand(row);
    });
  }

  public async removeBrand(
    actor: WorkspaceActor,
    brandId: string,
    correlationId: string,
  ): Promise<void> {
    await this.withContext(actor, "write", async (client) => {
      const dependencies = await client.query(
        `
          SELECT 1 FROM "social_accounts" WHERE "brandId" = $1::uuid
          UNION ALL SELECT 1 FROM "content_items" WHERE "brandId" = $1::uuid
          UNION ALL SELECT 1 FROM "moderation_rules" WHERE "brandId" = $1::uuid
          LIMIT 1
        `,
        [brandId],
      );
      if (dependencies.rowCount !== 0) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Brand is in use and cannot be deleted",
        );
      }
      const removed = await client.query(
        `DELETE FROM "brands" WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid`,
        [brandId, actor.workspaceId],
      );
      if (removed.rowCount !== 1) {
        throw new DomainError("VALIDATION_ERROR", "Brand profile not found");
      }
      await this.insertAudit(client, actor, {
        action: "brand.deleted",
        resourceType: "brand",
        resourceId: brandId,
        correlationId,
        metadata: {},
      });
    });
  }

  public async listAccounts(
    actor: WorkspaceActor,
  ): Promise<readonly AccountSummary[]> {
    return this.withContext(actor, "read", async (client) => {
      const accounts = await client.query<AccountRow>(`
        SELECT
          account."id"::text AS "id",
          account."brandId"::text AS "brandId",
          platform."slug" AS "platform",
          platform."displayName" AS "platformDisplayName",
          account."displayName",
          account."username",
          account."accountType",
          account."status"::text AS "status",
          account."grantedScopes",
          account."tokenStatusReason",
          credential."accessExpiresAt",
          CASE
            WHEN platform."slug" = 'mock' THEN 'NOT_APPLICABLE'
            WHEN account."status" IN ('DISCONNECTED', 'REVOKED') THEN 'REVOKED'
            WHEN credential."id" IS NULL THEN 'MISSING'
            WHEN credential."revokedAt" IS NOT NULL THEN 'REVOKED'
            WHEN credential."accessExpiresAt" IS NULL THEN 'VALID'
            WHEN credential."accessExpiresAt" <= NOW() THEN 'EXPIRED'
            WHEN credential."accessExpiresAt" <= NOW() + INTERVAL '7 days' THEN 'EXPIRING'
            ELSE 'VALID'
          END AS "tokenStatus",
          account."lastSyncedAt",
          comment_sync."lastSyncedAt" AS "commentLastSyncedAt",
          comment_sync."lastFullSyncedAt" AS "commentLastFullSyncedAt",
          comment_sync."nextSyncAt" AS "commentNextSyncAt",
          comment_sync."failureCount" AS "commentSyncFailureCount",
          comment_sync."lastError" AS "commentSyncError",
          analytics_sync."lastSyncedAt" AS "analyticsLastSyncedAt",
          analytics_sync."nextSyncAt" AS "analyticsNextSyncAt",
          analytics_sync."failureCount" AS "analyticsSyncFailureCount",
          analytics_sync."lastError" AS "analyticsSyncError"
        FROM "social_accounts" AS account
        INNER JOIN "platforms" AS platform ON platform."id" = account."platformId"
        LEFT JOIN "oauth_credentials" AS credential
          ON credential."socialAccountId" = account."id"
        LEFT JOIN "sync_cursors" AS comment_sync
          ON comment_sync."socialAccountId" = account."id"
          AND comment_sync."resource" = 'comments'
        LEFT JOIN "sync_cursors" AS analytics_sync
          ON analytics_sync."socialAccountId" = account."id"
          AND analytics_sync."resource" = 'analytics'
        ORDER BY platform."displayName" ASC, account."displayName" ASC, account."id" ASC
      `);
      const capabilities = await client.query<CapabilityRow>(`
        SELECT
          "socialAccountId"::text AS "socialAccountId",
          "key",
          "status"::text AS "status",
          "available",
          "reason"
        FROM "account_capabilities"
        ORDER BY "socialAccountId" ASC, "key" ASC
      `);
      const byAccount = new Map<string, CapabilitySummary[]>();
      for (const capability of capabilities.rows) {
        const values = byAccount.get(capability.socialAccountId) ?? [];
        values.push({
          key: capability.key,
          status: parseCapabilityStatus(capability.status),
          available: capability.available,
          reason: capability.reason,
        });
        byAccount.set(capability.socialAccountId, values);
      }
      return accounts.rows.map((account) => ({
        id: account.id,
        brandId: account.brandId,
        platform: account.platform,
        platformDisplayName: account.platformDisplayName,
        displayName: account.displayName,
        username: account.username,
        accountType: account.accountType,
        status: parseAccountStatus(account.status),
        grantedScopes: account.grantedScopes,
        tokenStatus: account.tokenStatus,
        tokenStatusReason: account.tokenStatusReason,
        accessExpiresAt: iso(account.accessExpiresAt),
        lastSyncedAt: iso(account.lastSyncedAt),
        commentLastSyncedAt: iso(account.commentLastSyncedAt),
        commentLastFullSyncedAt: iso(account.commentLastFullSyncedAt),
        commentNextSyncAt: iso(account.commentNextSyncAt),
        commentSyncFailureCount: account.commentSyncFailureCount ?? 0,
        commentSyncError: account.commentSyncError,
        analyticsLastSyncedAt: iso(account.analyticsLastSyncedAt),
        analyticsNextSyncAt: iso(account.analyticsNextSyncAt),
        analyticsSyncFailureCount: account.analyticsSyncFailureCount ?? 0,
        analyticsSyncError: account.analyticsSyncError,
        capabilities: byAccount.get(account.id) ?? [],
      }));
    });
  }

  public async listContent(
    actor: WorkspaceActor,
    limit: number,
  ): Promise<readonly ContentView[]> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<ContentRow>(
        `
          SELECT
            item."id"::text AS "id",
            item."brandId"::text AS "brandId",
            item."sourceMediaId"::text AS "sourceMediaId",
            brand."name" AS "brandName",
            item."status"::text AS "status",
            item."title",
            item."text",
            item."version",
            item."createdAt",
            item."updatedAt"
          FROM "content_items" AS item
          INNER JOIN "brands" AS brand ON brand."id" = item."brandId"
          ORDER BY item."updatedAt" DESC, item."id" DESC
          LIMIT $1
        `,
        [limit],
      );
      return this.mapContent(client, result.rows);
    });
  }

  public async createContent(
    actor: WorkspaceActor,
    input: CreateContentInput,
  ): Promise<ContentView> {
    return this.withContext(actor, "write", async (client) => {
      await this.assertBrandAndAccounts(
        client,
        input.brandId,
        input.variants.map((variant) => variant.socialAccountId),
      );
      const requiresMedia = input.variants.some(
        (variant) => variant.kind !== "TEXT",
      );
      if (
        requiresMedia &&
        (input.sourceMediaId === undefined || input.sourceMediaId === null)
      ) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Image and video content requires a ready source media asset",
        );
      }
      if (
        !requiresMedia &&
        input.sourceMediaId !== undefined &&
        input.sourceMediaId !== null
      ) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Text-only content cannot reference a source media asset",
        );
      }
      if (input.sourceMediaId !== undefined && input.sourceMediaId !== null) {
        await this.assertReadyMedia(
          client,
          input.sourceMediaId,
          input.variants.map((variant) => variant.kind),
        );
      }
      for (const variant of input.variants) {
        if (
          variant.thumbnailMediaId !== undefined &&
          variant.thumbnailMediaId !== null
        ) {
          await this.assertReadyThumbnail(client, variant.thumbnailMediaId);
        }
      }
      const contentId = randomUUID();
      await client.query(
        `
          INSERT INTO "content_items" (
            "id", "workspaceId", "brandId", "createdById", "sourceMediaId", "status", "title", "text", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'DRAFT', $6, $7, NOW())
        `,
        [
          contentId,
          actor.workspaceId,
          input.brandId,
          actor.userId,
          input.sourceMediaId ?? null,
          input.title ?? null,
          input.text,
        ],
      );
      const seenVariantKeys = new Set<string>();
      for (const variant of input.variants) {
        const variantKey = `${variant.socialAccountId}:${variant.kind}`;
        if (seenVariantKeys.has(variantKey)) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Duplicate account and content kind variant",
          );
        }
        seenVariantKeys.add(variantKey);
        await client.query(
          `
            INSERT INTO "content_variants" (
              "id", "workspaceId", "contentItemId", "socialAccountId", "thumbnailMediaId", "kind",
              "title", "text", "platformFields", "validationErrors", "updatedAt"
            ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::"ContentKind", $7, $8, $9::jsonb, '[]'::jsonb, NOW())
          `,
          [
            randomUUID(),
            actor.workspaceId,
            contentId,
            variant.socialAccountId,
            variant.thumbnailMediaId ?? null,
            variant.kind,
            variant.title ?? null,
            variant.text,
            JSON.stringify(variant.platformFields),
          ],
        );
      }
      await this.insertOutbox(client, actor, {
        name: "content.created",
        aggregateType: "content_item",
        aggregateId: contentId,
        correlationId: input.correlationId,
        payload: { contentItemId: contentId },
      });
      return this.requireContent(client, contentId);
    });
  }

  public async updateContent(
    actor: WorkspaceActor,
    input: UpdateContentInput,
  ): Promise<ContentView> {
    return this.withContext(actor, "write", async (client) => {
      const result = await client.query(
        `
          UPDATE "content_items"
          SET "title" = $3, "text" = $4, "version" = "version" + 1, "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
            AND "version" = $5 AND "status" IN ('DRAFT', 'READY')
        `,
        [
          input.contentId,
          actor.workspaceId,
          input.title ?? null,
          input.text,
          input.expectedVersion,
        ],
      );
      if (result.rowCount !== 1) {
        const exists = await client.query(
          `SELECT 1 FROM "content_items" WHERE "id" = $1::uuid`,
          [input.contentId],
        );
        if (exists.rowCount === 0) {
          throw new DomainError("VALIDATION_ERROR", "Content item not found");
        }
        throw new DomainError(
          "VALIDATION_ERROR",
          "Content changed or can no longer be edited",
        );
      }
      const seenVariants = new Set<string>();
      for (const variant of input.variants) {
        if (seenVariants.has(variant.id)) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "A content variant can only be updated once per request",
          );
        }
        seenVariants.add(variant.id);
        const updated = await client.query(
          `
            UPDATE "content_variants"
            SET "title" = $5, "text" = $6, "platformFields" = $7::jsonb,
              "validationErrors" = '[]'::jsonb,
              "version" = "version" + 1, "updatedAt" = NOW()
            WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
              AND "contentItemId" = $3::uuid AND "version" = $4
          `,
          [
            variant.id,
            actor.workspaceId,
            input.contentId,
            variant.expectedVersion,
            variant.title,
            variant.text,
            JSON.stringify(variant.platformFields),
          ],
        );
        if (updated.rowCount !== 1) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "A content variant changed or no longer belongs to this draft",
          );
        }
      }
      await this.insertOutbox(client, actor, {
        name: "content.updated",
        aggregateType: "content_item",
        aggregateId: input.contentId,
        correlationId: input.correlationId,
        payload: { contentItemId: input.contentId },
      });
      return this.requireContent(client, input.contentId);
    });
  }

  public async requestPublish(
    actor: WorkspaceActor,
    input: RequestPublishInput,
  ): Promise<PublishingJobView> {
    return this.withContext(actor, "write", async (client) => {
      const scheduledAt =
        input.scheduledAt === undefined ? null : new Date(input.scheduledAt);
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        [`${actor.workspaceId}:publish:${input.idempotencyKey}`],
      );
      const existing = await client.query<
        (PublishingJobRow & { readonly requestedById: string }) & QueryResultRow
      >(
        `
          SELECT "id"::text AS "id", "contentItemId"::text AS "contentItemId",
            "requestedById"::text AS "requestedById", "status"::text AS "status",
            "scheduledAt", "requestedZone", "createdAt", "updatedAt"
          FROM "publishing_jobs" WHERE "idempotencyKey" = $1
          FOR UPDATE
        `,
        [input.idempotencyKey],
      );
      const existingJob = existing.rows[0];
      if (existingJob !== undefined) {
        if (
          existingJob.contentItemId !== input.contentId ||
          existingJob.requestedById !== actor.userId ||
          existingJob.requestedZone !== (input.requestedZone ?? null) ||
          existingJob.scheduledAt?.getTime() !== scheduledAt?.getTime()
        ) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Idempotency key was already used for a different publishing request",
          );
        }
        return this.requirePublishingJob(client, existingJob.id);
      }
      const content = await client.query<
        { readonly status: string } & QueryResultRow
      >(
        `SELECT "status"::text AS "status" FROM "content_items" WHERE "id" = $1::uuid FOR UPDATE`,
        [input.contentId],
      );
      const contentRow = content.rows[0];
      if (contentRow === undefined) {
        throw new DomainError("VALIDATION_ERROR", "Content item not found");
      }
      if (contentRow.status === "ARCHIVED") {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Archived content cannot be published",
        );
      }
      const variants = await client.query<
        {
          readonly id: string;
          readonly socialAccountId: string;
          readonly kind: string;
        } & QueryResultRow
      >(
        `
          SELECT variant."id"::text AS "id", variant."socialAccountId"::text AS "socialAccountId", variant."kind"::text AS "kind"
          FROM "content_variants" AS variant
          INNER JOIN "social_accounts" AS account ON account."id" = variant."socialAccountId"
          INNER JOIN "account_capabilities" AS capability
            ON capability."socialAccountId" = account."id"
            AND capability."key" = CASE variant."kind"::text
              WHEN 'TEXT' THEN 'PUBLISH_TEXT'
              WHEN 'IMAGE' THEN 'PUBLISH_IMAGE'
              WHEN 'VIDEO' THEN 'PUBLISH_VIDEO'
              WHEN 'SHORT' THEN 'PUBLISH_SHORT'
              WHEN 'STORY' THEN 'PUBLISH_STORY'
            END
          WHERE variant."contentItemId" = $1::uuid
            AND account."status" = 'ACTIVE'
            AND capability."available" = true
          ORDER BY variant."id" ASC
        `,
        [input.contentId],
      );
      const totalVariants = await client.query(
        `SELECT 1 FROM "content_variants" WHERE "contentItemId" = $1::uuid`,
        [input.contentId],
      );
      if (totalVariants.rowCount === 0) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Content has no platform variants",
        );
      }
      if (variants.rowCount !== totalVariants.rowCount) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "One or more targets cannot publish this content kind",
        );
      }
      if (
        scheduledAt !== null &&
        scheduledAt.getTime() <= Date.now() - 30_000
      ) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Scheduled time is in the past",
        );
      }
      const publishingJobId = randomUUID();
      await client.query(
        `
          INSERT INTO "publishing_jobs" (
            "id", "workspaceId", "contentItemId", "requestedById", "status",
            "correlationId", "idempotencyKey", "scheduledAt", "requestedZone", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'QUEUED', $5, $6, $7, $8, NOW())
        `,
        [
          publishingJobId,
          actor.workspaceId,
          input.contentId,
          actor.userId,
          input.correlationId,
          input.idempotencyKey,
          scheduledAt,
          input.requestedZone ?? null,
        ],
      );
      for (const variant of variants.rows) {
        const targetId = randomUUID();
        await client.query(
          `
            INSERT INTO "publishing_targets" (
              "id", "workspaceId", "publishingJobId", "contentVariantId", "socialAccountId",
              "status", "idempotencyKey", "scheduledAt", "nextAttemptAt", "updatedAt"
            ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'QUEUED', $6, $7, $7, NOW())
          `,
          [
            targetId,
            actor.workspaceId,
            publishingJobId,
            variant.id,
            variant.socialAccountId,
            `publish:${targetId}`,
            scheduledAt ?? new Date(),
          ],
        );
      }
      await client.query(
        `UPDATE "content_items" SET "status" = $2::"ContentStatus", "updatedAt" = NOW() WHERE "id" = $1::uuid`,
        [input.contentId, scheduledAt === null ? "READY" : "SCHEDULED"],
      );
      await this.insertOutbox(client, actor, {
        name: "publish.requested",
        aggregateType: "publishing_job",
        aggregateId: publishingJobId,
        correlationId: input.correlationId,
        payload: { publishingJobId },
      });
      return this.requirePublishingJob(client, publishingJobId);
    });
  }

  public async getPublishingJob(
    actor: WorkspaceActor,
    publishingJobId: string,
  ): Promise<PublishingJobView> {
    return this.withContext(actor, "read", async (client) =>
      this.requirePublishingJob(client, publishingJobId),
    );
  }

  public async listPublishingJobs(
    actor: WorkspaceActor,
    limit: number,
  ): Promise<readonly PublishingJobView[]> {
    return this.withContext(actor, "read", async (client) => {
      const result = await client.query<PublishingJobRow>(
        `
          SELECT "id"::text AS "id", "contentItemId"::text AS "contentItemId",
            "status"::text AS "status", "scheduledAt", "requestedZone",
            "createdAt", "updatedAt"
          FROM "publishing_jobs"
          ORDER BY "createdAt" DESC, "id" DESC
          LIMIT $1
        `,
        [limit],
      );
      return this.mapJobs(client, result.rows);
    });
  }

  public async retryPublishingTarget(
    actor: WorkspaceActor,
    input: PublishingTargetCommandInput,
  ): Promise<PublishingJobView> {
    return this.withContext(actor, "write", async (client) => {
      await this.lockPublishingCommand(client, actor, input.idempotencyKey);
      if (
        await this.isPublishingCommandReplay(
          client,
          input,
          "publish.target_retry_requested",
        )
      ) {
        return this.requirePublishingJob(client, input.publishingJobId);
      }
      const target = await this.requirePublishingTargetForCommand(
        client,
        input,
      );
      if (target.status !== "FAILED") {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Only a failed publishing target can be retried manually",
        );
      }
      if (target.accountStatus !== "ACTIVE") {
        throw new DomainError(
          "VALIDATION_ERROR",
          "The publishing account must be active before retrying",
        );
      }
      if (target.attemptCount >= 20) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "The manual publishing retry safety limit has been reached",
        );
      }
      await client.query(
        `
          UPDATE "publishing_targets" SET
            "status" = 'RETRYING', "stateVersion" = "stateVersion" + 1,
            "maxAttempts" = "attemptCount" + 1,
            "nextAttemptAt" = NOW(), "lastErrorCategory" = NULL,
            "lastErrorMessage" = NULL, "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "publishingJobId" = $2::uuid
        `,
        [input.publishingTargetId, input.publishingJobId],
      );
      await client.query(
        `UPDATE "publishing_jobs" SET "status" = 'RETRYING', "updatedAt" = NOW()
          WHERE "id" = $1::uuid`,
        [input.publishingJobId],
      );
      await this.insertPublishingCommandAudit(
        client,
        actor,
        input,
        "publish.target_retry_requested",
        target,
      );
      await this.insertOutbox(client, actor, {
        name: "publish.retry_requested",
        aggregateType: "publishing_target",
        aggregateId: input.publishingTargetId,
        correlationId: input.correlationId,
        payload: {
          publishingJobId: input.publishingJobId,
          publishingTargetId: input.publishingTargetId,
        },
      });
      return this.requirePublishingJob(client, input.publishingJobId);
    });
  }

  public async cancelPublishingTarget(
    actor: WorkspaceActor,
    input: PublishingTargetCommandInput,
  ): Promise<PublishingJobView> {
    return this.withContext(actor, "write", async (client) => {
      await this.lockPublishingCommand(client, actor, input.idempotencyKey);
      if (
        await this.isPublishingCommandReplay(
          client,
          input,
          "publish.target_cancelled",
        )
      ) {
        return this.requirePublishingJob(client, input.publishingJobId);
      }
      const target = await this.requirePublishingTargetForCommand(
        client,
        input,
      );
      if (
        !new Set(["DRAFT", "QUEUED", "WAITING_RATE_LIMIT", "RETRYING"]).has(
          target.status,
        )
      ) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "A publishing target can only be cancelled before provider dispatch",
        );
      }
      await client.query(
        `
          UPDATE "publishing_targets" SET
            "status" = 'CANCELLED', "stateVersion" = "stateVersion" + 1,
            "nextAttemptAt" = NULL, "lastErrorCategory" = NULL,
            "lastErrorMessage" = NULL, "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "publishingJobId" = $2::uuid
        `,
        [input.publishingTargetId, input.publishingJobId],
      );
      await this.refreshPublishingJobStatus(client, input.publishingJobId);
      await this.insertPublishingCommandAudit(
        client,
        actor,
        input,
        "publish.target_cancelled",
        target,
      );
      await this.insertOutbox(client, actor, {
        name: "publish.cancelled",
        aggregateType: "publishing_target",
        aggregateId: input.publishingTargetId,
        correlationId: input.correlationId,
        payload: {
          publishingJobId: input.publishingJobId,
          publishingTargetId: input.publishingTargetId,
        },
      });
      return this.requirePublishingJob(client, input.publishingJobId);
    });
  }

  public async listComments(
    actor: WorkspaceActor,
    filters: CommentFilters,
  ): Promise<readonly CommentView[]> {
    return this.withContext(actor, "read", async (client) => {
      const values: unknown[] = [filters.limit];
      const clauses = ['comment."deletedAt" IS NULL'];
      if (filters.needsReview !== undefined) {
        values.push(filters.needsReview);
        clauses.push(`comment."needsReview" = $${String(values.length)}`);
      }
      if (filters.unanswered !== undefined) {
        clauses.push(
          filters.unanswered
            ? 'comment."answeredAt" IS NULL'
            : 'comment."answeredAt" IS NOT NULL',
        );
      }
      if (filters.platform !== undefined) {
        values.push(filters.platform);
        clauses.push(`platform."slug" = $${String(values.length)}`);
      }
      if (filters.query !== undefined) {
        values.push(`%${filters.query}%`);
        clauses.push(
          `(comment."text" ILIKE $${String(values.length)} OR comment."authorName" ILIKE $${String(values.length)})`,
        );
      }
      const result = await client.query<CommentRow>(
        `
          SELECT
            comment."id"::text AS "id",
            comment."platformCommentId",
            comment."socialAccountId"::text AS "socialAccountId",
            account."displayName" AS "accountDisplayName",
            platform."slug" AS "platform",
            post."platformPostId",
            comment."authorName",
            comment."authorPlatformId",
            comment."text",
            comment."publishedAt",
            comment."likeCount",
            comment."status"::text AS "status",
            (comment."answeredAt" IS NOT NULL) AS "answered",
            comment."manuallyFlagged",
            comment."needsReview",
            EXISTS (
              SELECT 1 FROM "account_capabilities" capability
              WHERE capability."socialAccountId" = account."id"
                AND capability."key" = 'COMMENTS_REPLY' AND capability."available" = true
            ) AS "canReply",
            EXISTS (
              SELECT 1 FROM "account_capabilities" capability
              WHERE capability."socialAccountId" = account."id"
                AND capability."key" = 'COMMENTS_HIDE' AND capability."available" = true
            ) AS "canHide",
            EXISTS (
              SELECT 1 FROM "account_capabilities" capability
              WHERE capability."socialAccountId" = account."id"
                AND capability."key" = 'COMMENTS_DELETE' AND capability."available" = true
            ) AS "canDelete",
            analysis."classifications",
            analysis."sentiment",
            analysis."confidence",
            analysis."toxicity",
            analysis."spamProbability",
            analysis."recommendedAction",
            analysis."suggestedReply",
            analysis."model" AS "analysisModel",
            analysis."completedAt" AS "analysisCompletedAt"
          FROM "comments" AS comment
          INNER JOIN "social_accounts" AS account ON account."id" = comment."socialAccountId"
          INNER JOIN "platforms" AS platform ON platform."id" = account."platformId"
          LEFT JOIN "platform_posts" AS post ON post."id" = comment."platformPostRecordId"
          LEFT JOIN LATERAL (
            SELECT candidate."classifications", candidate."sentiment", candidate."confidence",
              candidate."toxicity", candidate."spamProbability", candidate."recommendedAction",
              CASE WHEN jsonb_typeof(candidate."output"->'suggestedReply') = 'string'
                THEN candidate."output"->>'suggestedReply' ELSE NULL END AS "suggestedReply",
              candidate."model", candidate."completedAt"
            FROM "ai_analyses" AS candidate
            WHERE candidate."commentId" = comment."id" AND candidate."status" = 'COMPLETED'
            ORDER BY candidate."completedAt" DESC NULLS LAST, candidate."createdAt" DESC
            LIMIT 1
          ) AS analysis ON true
          WHERE ${clauses.join(" AND ")}
          ORDER BY comment."publishedAt" DESC, comment."id" DESC
          LIMIT $1
        `,
        values,
      );
      return result.rows.map((row) => {
        const analysis: CommentAnalysisView | null =
          row.analysisModel === null
            ? null
            : {
                classifications: row.classifications ?? [],
                sentiment: row.sentiment,
                confidence: row.confidence,
                toxicity: row.toxicity,
                spamProbability: row.spamProbability,
                recommendedAction: row.recommendedAction,
                suggestedReply: row.suggestedReply,
                model: row.analysisModel,
                completedAt: iso(row.analysisCompletedAt),
              };
        return {
          id: row.id,
          platformCommentId: row.platformCommentId,
          socialAccountId: row.socialAccountId,
          accountDisplayName: row.accountDisplayName,
          platform: row.platform,
          platformPostId: row.platformPostId,
          authorName: row.authorName,
          authorPlatformId: row.authorPlatformId,
          text: row.text,
          publishedAt: row.publishedAt.toISOString(),
          likeCount: row.likeCount,
          status: row.status,
          answered: row.answered,
          manuallyFlagged: row.manuallyFlagged,
          needsReview: row.needsReview,
          capabilities: {
            reply: row.canReply,
            hide: row.canHide,
            delete: row.canDelete,
          },
          analysis,
        };
      });
    });
  }

  public async createBulkModerationPreview(
    actor: WorkspaceActor,
    input: {
      readonly commentIds: readonly string[];
      readonly action: BulkModerationAction;
      readonly reason: string;
    },
  ): Promise<BulkModerationPreviewView> {
    return this.withContext(actor, "write", async (client) => {
      const comments = await client.query<
        {
          readonly commentId: string;
          readonly exists: boolean;
          readonly canHide: boolean;
          readonly canDelete: boolean;
          readonly canAnalyze: boolean;
        } & QueryResultRow
      >(
        `
          SELECT requested."commentId"::text AS "commentId",
            (comment."id" IS NOT NULL) AS "exists",
            CASE WHEN comment."id" IS NULL THEN false ELSE EXISTS (
              SELECT 1 FROM "account_capabilities" capability
              WHERE capability."socialAccountId" = comment."socialAccountId"
                AND capability."key" = 'COMMENTS_HIDE' AND capability."available" = true
            ) END AS "canHide",
            CASE WHEN comment."id" IS NULL THEN false ELSE EXISTS (
              SELECT 1 FROM "account_capabilities" capability
              WHERE capability."socialAccountId" = comment."socialAccountId"
                AND capability."key" = 'COMMENTS_DELETE' AND capability."available" = true
            ) END AS "canDelete",
            CASE WHEN comment."id" IS NULL THEN false ELSE EXISTS (
              SELECT 1 FROM "ai_provider_configs" config WHERE config."enabled" = true
            ) END AS "canAnalyze"
          FROM unnest($1::uuid[]) WITH ORDINALITY AS requested("commentId", "position")
          LEFT JOIN "comments" comment
            ON comment."id" = requested."commentId" AND comment."deletedAt" IS NULL
          ORDER BY requested."position"
        `,
        [input.commentIds],
      );
      const items = comments.rows.map((comment): BulkModerationPreviewItem => {
        if (!comment.exists) {
          return {
            commentId: comment.commentId,
            allowed: false,
            reason: "Comment not found or no longer available",
          };
        }
        const allowed =
          input.action === "HIDE"
            ? comment.canHide
            : input.action === "DELETE"
              ? comment.canDelete
              : input.action === "ANALYZE"
                ? comment.canAnalyze
                : true;
        return {
          commentId: comment.commentId,
          allowed,
          reason: allowed
            ? null
            : `Action ${input.action} is unavailable for this account`,
        };
      });
      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + 5 * 60_000);
      await client.query(
        `
          INSERT INTO "moderation_bulk_previews" (
            "id", "workspaceId", "requestedById", "tokenHash", "action", "reason",
            "commentIds", "preview", "expiresAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7::uuid[], $8::jsonb, $9)
        `,
        [
          randomUUID(),
          actor.workspaceId,
          actor.userId,
          createHash("sha256").update(token).digest("hex"),
          input.action,
          input.reason,
          input.commentIds,
          JSON.stringify(items),
          expiresAt,
        ],
      );
      return {
        token,
        expiresAt: expiresAt.toISOString(),
        action: input.action,
        items,
      };
    });
  }

  public async claimBulkModerationPreview(
    actor: WorkspaceActor,
    token: string,
    idempotencyKey: string,
  ): Promise<ClaimedBulkModerationPreview> {
    return this.withContext(actor, "write", async (client) => {
      const claimed = await client.query<
        {
          readonly id: string;
          readonly requestedById: string;
          readonly action: string;
          readonly reason: string;
          readonly preview: unknown;
          readonly result: unknown;
          readonly expiresAt: Date;
          readonly idempotencyKey: string | null;
        } & QueryResultRow
      >(
        `
          SELECT "id"::text AS "id", "requestedById"::text AS "requestedById",
            "action", "reason", "preview", "result", "expiresAt", "idempotencyKey"
          FROM "moderation_bulk_previews" WHERE "tokenHash" = $1
          FOR UPDATE
        `,
        [createHash("sha256").update(token).digest("hex")],
      );
      const row = claimed.rows[0];
      if (row?.requestedById !== actor.userId) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Bulk moderation preview is invalid",
        );
      }
      if (
        row.idempotencyKey !== null &&
        row.idempotencyKey !== idempotencyKey
      ) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Bulk moderation preview was already used with another idempotency key",
        );
      }
      if (
        row.idempotencyKey === null &&
        row.expiresAt.getTime() <= Date.now()
      ) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Bulk moderation preview has expired",
        );
      }
      if (row.idempotencyKey === null) {
        await client.query(
          `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
          [`${actor.workspaceId}:bulk-moderation:${idempotencyKey}`],
        );
        const reused = await client.query(
          `SELECT 1 FROM "moderation_bulk_previews"
            WHERE "idempotencyKey" = $1 AND "id" <> $2::uuid`,
          [idempotencyKey, row.id],
        );
        if (reused.rowCount !== 0) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Idempotency key was already used for another bulk preview",
          );
        }
        await client.query(
          `UPDATE "moderation_bulk_previews" SET "idempotencyKey" = $2 WHERE "id" = $1::uuid`,
          [row.id, idempotencyKey],
        );
      }
      return {
        id: row.id,
        action: bulkAction(row.action),
        reason: row.reason,
        items: bulkPreviewItems(row.preview),
        existingResult:
          row.result === null ? null : bulkResultItems(row.result),
      };
    });
  }

  public async completeBulkModerationPreview(
    actor: WorkspaceActor,
    previewId: string,
    idempotencyKey: string,
    result: readonly BulkModerationResultItem[],
    correlationId: string,
  ): Promise<readonly BulkModerationResultItem[]> {
    return this.withContext(actor, "write", async (client) => {
      const completed = await client.query(
        `
          UPDATE "moderation_bulk_previews"
          SET "result" = $3::jsonb, "consumedAt" = NOW()
          WHERE "id" = $1::uuid AND "idempotencyKey" = $2 AND "consumedAt" IS NULL
        `,
        [previewId, idempotencyKey, JSON.stringify(result)],
      );
      if (completed.rowCount === 1) {
        const counts = result.reduce<Record<string, number>>(
          (summary, item) => {
            summary[item.status] = (summary[item.status] ?? 0) + 1;
            return summary;
          },
          {},
        );
        await this.insertAudit(client, actor, {
          action: "comment.bulk_moderation_completed",
          resourceType: "moderation_bulk_preview",
          resourceId: previewId,
          correlationId,
          metadata: { counts },
        });
        return result;
      }
      const existing = await client.query<
        { readonly result: unknown } & QueryResultRow
      >(
        `SELECT "result" FROM "moderation_bulk_previews"
          WHERE "id" = $1::uuid AND "idempotencyKey" = $2`,
        [previewId, idempotencyKey],
      );
      const stored = existing.rows[0]?.result;
      if (stored === undefined || stored === null) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Bulk moderation preview could not be completed",
        );
      }
      return bulkResultItems(stored);
    });
  }

  public async requestModeration(
    actor: WorkspaceActor,
    input: {
      readonly commentId: string;
      readonly action: "IGNORE" | "REPLY" | "FLAG" | "HIDE" | "DELETE";
      readonly reason: string;
      readonly text?: string;
      readonly idempotencyKey: string;
      readonly correlationId: string;
    },
  ): Promise<ModerationActionView> {
    return this.withContext(actor, "write", async (client) => {
      const requestedPayload =
        input.action === "REPLY" ? { text: input.text } : {};
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        [`${actor.workspaceId}:moderation:${input.idempotencyKey}`],
      );
      const existing = await client.query<
        (ModerationActionRow & {
          readonly actorUserId: string | null;
          readonly requestedPayload: unknown;
        }) &
          QueryResultRow
      >(
        `
          SELECT "id"::text AS "id", "commentId"::text AS "commentId",
            "actorUserId"::text AS "actorUserId", "action"::text AS "action",
            "status"::text AS "status", "reason", "requestedPayload", "createdAt"
          FROM "moderation_actions" WHERE "idempotencyKey" = $1
          FOR UPDATE
        `,
        [input.idempotencyKey],
      );
      const existingAction = existing.rows[0];
      if (existingAction !== undefined) {
        if (
          existingAction.commentId !== input.commentId ||
          existingAction.actorUserId !== actor.userId ||
          existingAction.action !== input.action ||
          existingAction.reason !== input.reason ||
          JSON.stringify(existingAction.requestedPayload) !==
            JSON.stringify(requestedPayload)
        ) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Idempotency key was already used for a different moderation request",
          );
        }
        return {
          id: existingAction.id,
          commentId: existingAction.commentId,
          action: existingAction.action,
          status: existingAction.status,
          reason: existingAction.reason,
          createdAt: existingAction.createdAt.toISOString(),
        };
      }
      const capabilityKey =
        input.action === "REPLY"
          ? "COMMENTS_REPLY"
          : input.action === "HIDE"
            ? "COMMENTS_HIDE"
            : input.action === "DELETE"
              ? "COMMENTS_DELETE"
              : null;
      const comment = await client.query<
        {
          readonly socialAccountId: string;
          readonly capabilityAvailable: boolean;
        } & QueryResultRow
      >(
        `
          SELECT comment."socialAccountId"::text AS "socialAccountId",
            CASE WHEN $2::text IS NULL THEN true ELSE EXISTS (
              SELECT 1 FROM "account_capabilities" capability
              WHERE capability."socialAccountId" = comment."socialAccountId"
                AND capability."key" = $2 AND capability."available" = true
            ) END AS "capabilityAvailable"
          FROM "comments" AS comment
          WHERE comment."id" = $1::uuid AND comment."deletedAt" IS NULL
          FOR UPDATE
        `,
        [input.commentId, capabilityKey],
      );
      const commentRow = comment.rows[0];
      if (commentRow === undefined) {
        throw new DomainError("VALIDATION_ERROR", "Comment not found");
      }
      if (!commentRow.capabilityAvailable) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Moderation action is unavailable for this account",
        );
      }
      const actionId = randomUUID();
      const completed = input.action === "IGNORE" || input.action === "FLAG";
      const capabilitySnapshot = {
        key: capabilityKey,
        available: commentRow.capabilityAvailable,
        checkedAt: new Date().toISOString(),
      };
      const result = await client.query<ModerationActionRow>(
        `
          INSERT INTO "moderation_actions" (
            "id", "workspaceId", "commentId", "actorUserId", "action", "status",
            "reason", "capabilitySnapshot", "idempotencyKey", "requestedPayload", "completedAt"
          ) VALUES (
            $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::"ModerationActionType",
            $6::"ModerationActionStatus", $7, $8::jsonb, $9, $10::jsonb, $11
          )
          RETURNING "id"::text AS "id", "commentId"::text AS "commentId",
            "action"::text AS "action", "status"::text AS "status", "reason", "createdAt"
        `,
        [
          actionId,
          actor.workspaceId,
          input.commentId,
          actor.userId,
          input.action,
          completed ? "COMPLETED" : "APPROVED",
          input.reason,
          JSON.stringify(capabilitySnapshot),
          input.idempotencyKey,
          JSON.stringify(requestedPayload),
          completed ? new Date() : null,
        ],
      );
      if (input.action === "IGNORE") {
        await client.query(
          `UPDATE "comments" SET "manuallyFlagged" = false,
            "providerNeedsReview" = false, "aiNeedsReview" = false,
            "ruleNeedsReview" = false, "needsReview" = false,
            "updatedAt" = NOW() WHERE "id" = $1::uuid`,
          [input.commentId],
        );
      } else if (input.action === "FLAG") {
        await client.query(
          `UPDATE "comments" SET "manuallyFlagged" = true, "needsReview" = true, "updatedAt" = NOW() WHERE "id" = $1::uuid`,
          [input.commentId],
        );
      } else {
        await this.insertOutbox(client, actor, {
          name: "moderation.requested",
          aggregateType: "moderation_action",
          aggregateId: actionId,
          correlationId: input.correlationId,
          payload: { moderationActionId: actionId },
        });
      }
      await client.query(
        `
          INSERT INTO "audit_logs" (
            "id", "workspaceId", "actorUserId", "actorType", "action", "resourceType",
            "resourceId", "correlationId", "reason", "metadata"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'USER', $4, 'comment', $5, $6, $7, $8::jsonb)
        `,
        [
          randomUUID(),
          actor.workspaceId,
          actor.userId,
          `comment.${input.action.toLowerCase()}`,
          input.commentId,
          input.correlationId,
          input.reason,
          JSON.stringify({ moderationActionId: actionId, capabilitySnapshot }),
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("Moderation action insert returned no row");
      }
      return {
        id: row.id,
        commentId: row.commentId,
        action: row.action,
        status: row.status,
        reason: row.reason,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  public async requestCommentAnalysis(
    actor: WorkspaceActor,
    input: {
      readonly commentId: string;
      readonly correlationId: string;
    },
  ): Promise<AIAnalysisRequestView> {
    return this.withContext(actor, "write", async (client) => {
      const source = await client.query<
        {
          readonly text: string;
          readonly platform: string;
          readonly authorName: string;
          readonly language: string;
          readonly tone: string;
          readonly doSay: unknown;
          readonly dontSay: unknown;
          readonly systemPrompt: string | null;
          readonly responseExamples: unknown;
        } & QueryResultRow
      >(
        `
          SELECT comment."text", comment."authorName", platform."slug" AS "platform",
            brand."language", brand."tone", brand."doSay", brand."dontSay",
            brand."systemPrompt", brand."responseExamples"
          FROM "comments" AS comment
          INNER JOIN "social_accounts" AS account ON account."id" = comment."socialAccountId"
          INNER JOIN "platforms" AS platform ON platform."id" = account."platformId"
          INNER JOIN "brands" AS brand ON brand."id" = account."brandId"
          WHERE comment."id" = $1::uuid AND comment."deletedAt" IS NULL
        `,
        [input.commentId],
      );
      const comment = source.rows[0];
      if (comment === undefined) {
        throw new DomainError("VALIDATION_ERROR", "Comment not found");
      }
      const provider = await client.query<
        {
          readonly id: string;
          readonly providerType: string;
          readonly model: string;
        } & QueryResultRow
      >(
        `
          SELECT "id"::text AS "id", "providerType", "model"
          FROM "ai_provider_configs"
          WHERE "enabled" = true
          ORDER BY "createdAt" ASC, "id" ASC
          LIMIT 1
        `,
      );
      const providerConfig = provider.rows[0];
      if (providerConfig === undefined) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "No enabled AI provider is configured for this workspace",
        );
      }
      const prompt = await client.query<
        { readonly id: string; readonly version: string } & QueryResultRow
      >(
        `
          SELECT "id"::text AS "id", "version"
          FROM "ai_prompt_versions"
          WHERE "taskType" = 'COMMENT_ANALYSIS'
          ORDER BY "createdAt" DESC, "id" DESC
          LIMIT 1
        `,
      );
      const promptVersion = prompt.rows[0];
      if (promptVersion === undefined) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "No comment-analysis prompt version is installed",
        );
      }
      const inputSnapshot = {
        commentId: input.commentId,
        platform: comment.platform,
        authorName: comment.authorName,
        commentText: comment.text,
      };
      const brandPolicy = {
        language: comment.language,
        tone: comment.tone,
        doSay: comment.doSay,
        dontSay: comment.dontSay,
        systemPrompt: comment.systemPrompt,
        responseExamples: comment.responseExamples,
      };
      const inputHash = createHash("sha256")
        .update(JSON.stringify({ inputSnapshot, brandPolicy }))
        .digest("hex");
      const analysis = await client.query<
        {
          readonly id: string;
          readonly commentId: string;
          readonly status: string;
          readonly provider: string;
          readonly model: string;
          readonly createdAt: Date;
        } & QueryResultRow
      >(
        `
          INSERT INTO "ai_analyses" (
            "id", "workspaceId", "commentId", "providerConfigId", "promptVersionId",
            "taskType", "status", "provider", "model", "inputHash",
            "inputSnapshot", "brandPolicy", "updatedAt"
          ) VALUES (
            $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
            'COMMENT_ANALYSIS', 'QUEUED', $6, $7, $8, $9::jsonb, $10::jsonb, NOW()
          )
          ON CONFLICT ("commentId", "taskType", "inputHash", "promptVersionId", "providerConfigId", "model")
          DO UPDATE SET
            "status" = CASE WHEN "ai_analyses"."status" = 'COMPLETED'
              THEN 'COMPLETED'::"AIAnalysisStatus" ELSE 'QUEUED'::"AIAnalysisStatus" END,
            "stateVersion" = CASE WHEN "ai_analyses"."status" = 'COMPLETED'
              THEN "ai_analyses"."stateVersion" ELSE "ai_analyses"."stateVersion" + 1 END,
            "attemptCount" = CASE WHEN "ai_analyses"."status" = 'COMPLETED'
              THEN "ai_analyses"."attemptCount" ELSE 0 END,
            "nextAttemptAt" = NULL, "processingStartedAt" = NULL,
            "failureReason" = NULL, "updatedAt" = NOW()
          RETURNING "id"::text AS "id", "commentId"::text AS "commentId",
            "status"::text AS "status", "provider", "model", "createdAt"
        `,
        [
          randomUUID(),
          actor.workspaceId,
          input.commentId,
          providerConfig.id,
          promptVersion.id,
          providerConfig.providerType,
          providerConfig.model,
          inputHash,
          JSON.stringify(inputSnapshot),
          JSON.stringify(brandPolicy),
        ],
      );
      const row = analysis.rows[0];
      if (row === undefined) {
        throw new Error("AI analysis request returned no row");
      }
      if (row.status !== "COMPLETED") {
        await this.insertOutbox(client, actor, {
          name: "comment.ai_analysis_requested",
          aggregateType: "ai_analysis",
          aggregateId: row.id,
          correlationId: input.correlationId,
          payload: { aiAnalysisId: row.id, commentId: input.commentId },
        });
      }
      return {
        id: row.id,
        commentId: row.commentId,
        status: row.status,
        provider: row.provider,
        model: row.model,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  private async assertBrandAndAccounts(
    client: PoolClient,
    brandId: string,
    accountIds: readonly string[],
  ): Promise<void> {
    const brand = await client.query(
      `SELECT 1 FROM "brands" WHERE "id" = $1::uuid`,
      [brandId],
    );
    if (brand.rowCount !== 1) {
      throw new DomainError("VALIDATION_ERROR", "Brand not found");
    }
    const uniqueIds = [...new Set(accountIds)];
    const accounts = await client.query(
      `SELECT "id" FROM "social_accounts" WHERE "id" = ANY($1::uuid[]) AND "brandId" = $2::uuid AND "status" = 'ACTIVE'`,
      [uniqueIds, brandId],
    );
    if (accounts.rowCount !== uniqueIds.length) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Account not found, inactive, or assigned to another brand",
      );
    }
  }

  private async assertReadyMedia(
    client: PoolClient,
    mediaAssetId: string,
    contentKinds: readonly ContentKind[],
  ): Promise<void> {
    const expectedKinds = new Set(
      contentKinds
        .filter((contentKind) => contentKind !== "TEXT")
        .map((contentKind) => (contentKind === "IMAGE" ? "IMAGE" : "VIDEO")),
    );
    if (expectedKinds.size !== 1 || contentKinds.includes("TEXT")) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "One source media asset requires compatible non-text content variants",
      );
    }
    const result = await client.query<
      { readonly kind: string; readonly state: string } & QueryResultRow
    >(
      `SELECT "kind"::text AS "kind", "state"::text AS "state" FROM "media_assets" WHERE "id" = $1::uuid`,
      [mediaAssetId],
    );
    const media = result.rows[0];
    if (media?.state !== "READY") {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Source media is missing or has not passed inspection",
      );
    }
    if (media.kind !== "IMAGE" && media.kind !== "VIDEO") {
      throw new Error("Database returned an invalid media kind");
    }
    if (!expectedKinds.has(media.kind)) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Source media kind does not match the content variants",
      );
    }
  }

  private async assertReadyThumbnail(
    client: PoolClient,
    mediaAssetId: string,
  ): Promise<void> {
    const result = await client.query<
      {
        readonly kind: string;
        readonly state: string;
        readonly mimeType: string | null;
        readonly sizeBytes: string | null;
      } & QueryResultRow
    >(
      `
        SELECT asset."kind"::text AS "kind", asset."state"::text AS "state",
          variant."mimeType", variant."sizeBytes"::text AS "sizeBytes"
        FROM "media_assets" AS asset
        LEFT JOIN "media_variants" AS variant
          ON variant."mediaAssetId" = asset."id"
          AND variant."variantKey" = 'original' AND variant."state" = 'READY'
        WHERE asset."id" = $1::uuid
      `,
      [mediaAssetId],
    );
    const media = result.rows[0];
    if (
      media?.kind !== "IMAGE" ||
      media.state !== "READY" ||
      media.mimeType === null ||
      media.sizeBytes === null
    ) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Thumbnail is missing or has not passed image inspection",
      );
    }
    if (!new Set(["image/jpeg", "image/png"]).has(media.mimeType)) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Thumbnail must be a JPEG or PNG image",
      );
    }
    if (Number(media.sizeBytes) > 2 * 1024 * 1024) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Thumbnail must not exceed 2 MB",
      );
    }
  }

  private async requireContent(
    client: PoolClient,
    contentId: string,
  ): Promise<ContentView> {
    const result = await client.query<ContentRow>(
      `
        SELECT item."id"::text AS "id", item."brandId"::text AS "brandId", brand."name" AS "brandName",
          item."sourceMediaId"::text AS "sourceMediaId",
          item."status"::text AS "status", item."title", item."text", item."version", item."createdAt", item."updatedAt"
        FROM "content_items" AS item
        INNER JOIN "brands" AS brand ON brand."id" = item."brandId"
        WHERE item."id" = $1::uuid
      `,
      [contentId],
    );
    const mapped = await this.mapContent(client, result.rows);
    const content = mapped[0];
    if (content === undefined) {
      throw new DomainError("VALIDATION_ERROR", "Content item not found");
    }
    return content;
  }

  private async mapContent(
    client: PoolClient,
    rows: readonly ContentRow[],
  ): Promise<readonly ContentView[]> {
    if (rows.length === 0) {
      return [];
    }
    const variants = await client.query<ContentVariantRow>(
      `
        SELECT variant."id"::text AS "id", variant."contentItemId"::text AS "contentItemId",
          variant."socialAccountId"::text AS "socialAccountId", variant."thumbnailMediaId"::text AS "thumbnailMediaId",
          account."displayName" AS "accountDisplayName",
          platform."slug" AS "platform", variant."kind"::text AS "kind", variant."title", variant."text",
          variant."platformFields", variant."version"
        FROM "content_variants" AS variant
        INNER JOIN "social_accounts" AS account ON account."id" = variant."socialAccountId"
        INNER JOIN "platforms" AS platform ON platform."id" = account."platformId"
        WHERE variant."contentItemId" = ANY($1::uuid[])
        ORDER BY variant."createdAt" ASC, variant."id" ASC
      `,
      [rows.map((row) => row.id)],
    );
    const variantsByContent = new Map<string, ContentVariantView[]>();
    for (const variant of variants.rows) {
      const values = variantsByContent.get(variant.contentItemId) ?? [];
      values.push({
        id: variant.id,
        socialAccountId: variant.socialAccountId,
        thumbnailMediaId: variant.thumbnailMediaId,
        accountDisplayName: variant.accountDisplayName,
        platform: variant.platform,
        kind: parseContentKind(variant.kind),
        title: variant.title,
        text: variant.text,
        platformFields: record(variant.platformFields),
        version: variant.version,
      });
      variantsByContent.set(variant.contentItemId, values);
    }
    return rows.map((row) => ({
      id: row.id,
      brandId: row.brandId,
      brandName: row.brandName,
      sourceMediaId: row.sourceMediaId,
      status: parseContentStatus(row.status),
      title: row.title,
      text: row.text,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      variants: variantsByContent.get(row.id) ?? [],
    }));
  }

  private async lockPublishingCommand(
    client: PoolClient,
    actor: WorkspaceActor,
    idempotencyKey: string,
  ): Promise<void> {
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
      [`${actor.workspaceId}:publishing-command:${idempotencyKey}`],
    );
  }

  private async isPublishingCommandReplay(
    client: PoolClient,
    input: PublishingTargetCommandInput,
    expectedAction: string,
  ): Promise<boolean> {
    const result = await client.query<PublishingCommandReplayRow>(
      `
        SELECT "action", "resourceId",
          "metadata"->>'publishingJobId' AS "publishingJobId"
        FROM "audit_logs"
        WHERE "metadata"->>'idempotencyKey' = $1
          AND "action" IN (
            'publish.target_retry_requested', 'publish.target_cancelled'
          )
        ORDER BY "occurredAt" DESC, "id" DESC
        LIMIT 1
      `,
      [input.idempotencyKey],
    );
    const replay = result.rows[0];
    if (replay === undefined) return false;
    if (
      replay.action !== expectedAction ||
      replay.resourceId !== input.publishingTargetId ||
      replay.publishingJobId !== input.publishingJobId
    ) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Idempotency key was already used for a different publishing command",
      );
    }
    return true;
  }

  private async requirePublishingTargetForCommand(
    client: PoolClient,
    input: PublishingTargetCommandInput,
  ): Promise<PublishingTargetCommandRow> {
    const result = await client.query<PublishingTargetCommandRow>(
      `
        SELECT target."publishingJobId"::text AS "publishingJobId",
          target."status"::text AS "status", target."attemptCount",
          target."maxAttempts", target."lastErrorCategory",
          target."lastErrorMessage", account."status"::text AS "accountStatus"
        FROM "publishing_targets" target
        JOIN "publishing_jobs" job ON job."id" = target."publishingJobId"
        JOIN "social_accounts" account ON account."id" = target."socialAccountId"
        WHERE target."id" = $1::uuid AND job."id" = $2::uuid
        FOR UPDATE OF target, job
      `,
      [input.publishingTargetId, input.publishingJobId],
    );
    const target = result.rows[0];
    if (target === undefined) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Publishing target not found in the requested job",
      );
    }
    return target;
  }

  private async insertPublishingCommandAudit(
    client: PoolClient,
    actor: WorkspaceActor,
    input: PublishingTargetCommandInput,
    action: string,
    previous: PublishingTargetCommandRow,
  ): Promise<void> {
    await this.insertAudit(client, actor, {
      action,
      resourceType: "publishing_target",
      resourceId: input.publishingTargetId,
      correlationId: input.correlationId,
      metadata: {
        publishingJobId: input.publishingJobId,
        idempotencyKey: input.idempotencyKey,
        previousStatus: previous.status,
        previousAttemptCount: previous.attemptCount,
        previousMaxAttempts: previous.maxAttempts,
        previousErrorCategory: previous.lastErrorCategory,
        previousErrorMessage: previous.lastErrorMessage,
      },
    });
  }

  private async refreshPublishingJobStatus(
    client: PoolClient,
    publishingJobId: string,
  ): Promise<void> {
    const result = await client.query<PublishingAggregateRow>(
      `
        SELECT COUNT(*)::text AS "total",
          COUNT(*) FILTER (WHERE "status" = 'PUBLISHED')::text AS "published",
          COUNT(*) FILTER (WHERE "status" = 'FAILED')::text AS "failed",
          COUNT(*) FILTER (WHERE "status" = 'CANCELLED')::text AS "cancelled",
          COUNT(*) FILTER (WHERE "status" IN ('RETRYING', 'WAITING_RATE_LIMIT'))::text AS "retrying",
          COUNT(*) FILTER (WHERE "status" IN ('DRAFT', 'QUEUED'))::text AS "queued",
          COUNT(*) FILTER (WHERE "status" IN ('PROCESSING', 'UPLOADING', 'RECONCILING'))::text AS "active"
        FROM "publishing_targets"
        WHERE "publishingJobId" = $1::uuid
      `,
      [publishingJobId],
    );
    const aggregate = result.rows[0];
    if (aggregate === undefined) {
      throw new Error("Publishing aggregate disappeared");
    }
    const total = Number(aggregate.total);
    const published = Number(aggregate.published);
    const failed = Number(aggregate.failed);
    const cancelled = Number(aggregate.cancelled);
    const retrying = Number(aggregate.retrying);
    const queued = Number(aggregate.queued);
    const active = Number(aggregate.active);
    if (
      ![total, published, failed, cancelled, retrying, queued, active].every(
        Number.isSafeInteger,
      ) ||
      total < 1
    ) {
      throw new Error("Publishing aggregate is invalid");
    }
    const terminal = published + failed + cancelled;
    const status =
      published === total
        ? "PUBLISHED"
        : terminal === total && published > 0
          ? "PARTIALLY_PUBLISHED"
          : cancelled === total
            ? "CANCELLED"
            : terminal === total
              ? "FAILED"
              : retrying > 0
                ? "RETRYING"
                : active > 0
                  ? "PROCESSING"
                  : queued > 0
                    ? "QUEUED"
                    : "PROCESSING";
    await client.query(
      `UPDATE "publishing_jobs" SET "status" = $2::"PublishingJobStatus",
        "updatedAt" = NOW() WHERE "id" = $1::uuid`,
      [publishingJobId, status],
    );
  }

  private async requirePublishingJob(
    client: PoolClient,
    publishingJobId: string,
  ): Promise<PublishingJobView> {
    const result = await client.query<PublishingJobRow>(
      `
        SELECT "id"::text AS "id", "contentItemId"::text AS "contentItemId", "status"::text AS "status",
          "scheduledAt", "requestedZone", "createdAt", "updatedAt"
        FROM "publishing_jobs" WHERE "id" = $1::uuid
      `,
      [publishingJobId],
    );
    const jobs = await this.mapJobs(client, result.rows);
    const job = jobs[0];
    if (job === undefined) {
      throw new DomainError("VALIDATION_ERROR", "Publishing job not found");
    }
    return job;
  }

  private async mapJobs(
    client: PoolClient,
    jobs: readonly PublishingJobRow[],
  ): Promise<readonly PublishingJobView[]> {
    if (jobs.length === 0) {
      return [];
    }
    const result = await client.query<PublishingTargetRow>(
      `
        SELECT target."id"::text AS "id", target."publishingJobId"::text AS "publishingJobId",
          target."socialAccountId"::text AS "socialAccountId", account."displayName" AS "accountDisplayName",
          platform."slug" AS "platform", target."status"::text AS "status", target."attemptCount",
          target."maxAttempts", target."lastErrorCategory", target."lastErrorMessage", target."publishedAt"
        FROM "publishing_targets" AS target
        INNER JOIN "social_accounts" AS account ON account."id" = target."socialAccountId"
        INNER JOIN "platforms" AS platform ON platform."id" = account."platformId"
        WHERE target."publishingJobId" = ANY($1::uuid[])
        ORDER BY target."createdAt" ASC, target."id" ASC
      `,
      [jobs.map((job) => job.id)],
    );
    const targetsByJob = new Map<string, PublishingTargetView[]>();
    for (const row of result.rows) {
      const values = targetsByJob.get(row.publishingJobId) ?? [];
      values.push(mapTarget(row));
      targetsByJob.set(row.publishingJobId, values);
    }
    return jobs.map((job) => ({
      id: job.id,
      contentItemId: job.contentItemId,
      status: job.status,
      scheduledAt: iso(job.scheduledAt),
      requestedZone: job.requestedZone,
      createdAt: job.createdAt.toISOString(),
      updatedAt: job.updatedAt.toISOString(),
      targets: targetsByJob.get(job.id) ?? [],
    }));
  }

  private async insertAudit(
    client: PoolClient,
    actor: WorkspaceActor,
    entry: {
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
        entry.action,
        entry.resourceType,
        entry.resourceId,
        entry.correlationId,
        JSON.stringify(entry.metadata),
      ],
    );
  }

  private async insertOutbox(
    client: PoolClient,
    actor: WorkspaceActor,
    event: {
      readonly name: string;
      readonly aggregateType: string;
      readonly aggregateId: string;
      readonly correlationId: string;
      readonly payload: Readonly<Record<string, unknown>>;
    },
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO "outbox_events" (
          "id", "workspaceId", "name", "schemaVersion", "aggregateType", "aggregateId",
          "correlationId", "payload"
        ) VALUES ($1::uuid, $2::uuid, $3, 1, $4, $5::uuid, $6, $7::jsonb)
      `,
      [
        randomUUID(),
        actor.workspaceId,
        event.name,
        event.aggregateType,
        event.aggregateId,
        event.correlationId,
        JSON.stringify(event.payload),
      ],
    );
  }

  private async withContext<Result>(
    actor: WorkspaceActor,
    mode: TransactionMode,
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
