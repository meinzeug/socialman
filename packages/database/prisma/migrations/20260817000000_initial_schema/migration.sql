-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'DISABLED', 'PENDING');

-- CreateEnum
CREATE TYPE "MemberRole" AS ENUM ('OWNER', 'ADMIN', 'EDITOR', 'MODERATOR', 'VIEWER');

-- CreateEnum
CREATE TYPE "MemberStatus" AS ENUM ('ACTIVE', 'INVITED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "AccountStatus" AS ENUM ('CONNECTING', 'ACTIVE', 'DEGRADED', 'REAUTHORIZATION_REQUIRED', 'REVOKED', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "CapabilityStatus" AS ENUM ('SUPPORTED', 'RESTRICTED', 'UNSUPPORTED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "MediaKind" AS ENUM ('IMAGE', 'VIDEO', 'AUDIO');

-- CreateEnum
CREATE TYPE "MediaState" AS ENUM ('UPLOADING', 'QUARANTINED', 'INSPECTING', 'READY', 'REJECTED', 'DELETED');

-- CreateEnum
CREATE TYPE "ContentStatus" AS ENUM ('DRAFT', 'READY', 'SCHEDULED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ContentKind" AS ENUM ('TEXT', 'IMAGE', 'VIDEO', 'SHORT', 'STORY');

-- CreateEnum
CREATE TYPE "PublishingJobStatus" AS ENUM ('DRAFT', 'QUEUED', 'PROCESSING', 'PUBLISHED', 'PARTIALLY_PUBLISHED', 'FAILED', 'RETRYING', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PublishingTargetStatus" AS ENUM ('DRAFT', 'QUEUED', 'WAITING_RATE_LIMIT', 'PROCESSING', 'UPLOADING', 'RECONCILING', 'PUBLISHED', 'FAILED', 'RETRYING', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PublishingAttemptStatus" AS ENUM ('STARTED', 'SUCCEEDED', 'FAILED', 'OUTCOME_UNKNOWN');

-- CreateEnum
CREATE TYPE "InteractionType" AS ENUM ('COMMENT', 'REPLY', 'LIVE_CHAT');

-- CreateEnum
CREATE TYPE "CommentStatus" AS ENUM ('VISIBLE', 'HIDDEN', 'DELETED', 'HELD_FOR_REVIEW', 'REJECTED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "ModerationMode" AS ENUM ('ASSIST', 'SUGGEST', 'RULES_AI', 'AUTOMATIC');

-- CreateEnum
CREATE TYPE "AIAnalysisStatus" AS ENUM ('QUEUED', 'PROCESSING', 'COMPLETED', 'INVALID_OUTPUT', 'FAILED');

-- CreateEnum
CREATE TYPE "AIToolRequestStatus" AS ENUM ('PROPOSED', 'APPROVED', 'REJECTED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ModerationActionType" AS ENUM ('IGNORE', 'REPLY', 'FLAG', 'HIDE', 'UNHIDE', 'DELETE', 'BLOCK_USER', 'UNDO');

-- CreateEnum
CREATE TYPE "ModerationActionStatus" AS ENUM ('REQUESTED', 'APPROVED', 'EXECUTING', 'COMPLETED', 'FAILED', 'REJECTED', 'UNDONE');

-- CreateEnum
CREATE TYPE "WebhookProcessingStatus" AS ENUM ('RECEIVED', 'VERIFIED', 'REJECTED', 'QUEUED', 'PROCESSED', 'FAILED');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'CLAIMED', 'PUBLISHED', 'FAILED');

-- CreateEnum
CREATE TYPE "NotificationSeverity" AS ENUM ('INFO', 'WARNING', 'ERROR', 'CRITICAL');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('UNREAD', 'READ', 'DISMISSED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "displayName" VARCHAR(160) NOT NULL,
    "passwordHash" TEXT,
    "status" "UserStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspaces" (
    "id" UUID NOT NULL,
    "slug" VARCHAR(80) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "defaultTimezone" VARCHAR(100) NOT NULL DEFAULT 'UTC',
    "moderationMode" "ModerationMode" NOT NULL DEFAULT 'ASSIST',
    "ownerId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "workspaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspace_members" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "MemberRole" NOT NULL,
    "status" "MemberStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "workspace_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brands" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "description" TEXT,
    "language" VARCHAR(35) NOT NULL DEFAULT 'de',
    "tone" VARCHAR(80) NOT NULL DEFAULT 'neutral',
    "doSay" JSONB NOT NULL DEFAULT '[]',
    "dontSay" JSONB NOT NULL DEFAULT '[]',
    "systemPrompt" TEXT,
    "responseExamples" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "brands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platforms" (
    "id" UUID NOT NULL,
    "slug" VARCHAR(40) NOT NULL,
    "displayName" VARCHAR(80) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "adapterVersion" VARCHAR(80),
    "apiVersion" VARCHAR(80),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "platforms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_accounts" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "brandId" UUID NOT NULL,
    "platformId" UUID NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "displayName" VARCHAR(200) NOT NULL,
    "username" VARCHAR(200),
    "accountType" VARCHAR(80) NOT NULL,
    "status" "AccountStatus" NOT NULL DEFAULT 'CONNECTING',
    "grantedScopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tokenStatusReason" TEXT,
    "lastSyncedAt" TIMESTAMPTZ(3),
    "capabilityCheckedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "social_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_credentials" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "socialAccountId" UUID NOT NULL,
    "accessTokenCiphertext" BYTEA NOT NULL,
    "accessTokenNonce" BYTEA NOT NULL,
    "accessTokenTag" BYTEA NOT NULL,
    "refreshTokenCiphertext" BYTEA,
    "refreshTokenNonce" BYTEA,
    "refreshTokenTag" BYTEA,
    "wrappedDataKey" BYTEA NOT NULL,
    "keyVersion" VARCHAR(100) NOT NULL,
    "tokenType" VARCHAR(40),
    "accessExpiresAt" TIMESTAMPTZ(3),
    "refreshExpiresAt" TIMESTAMPTZ(3),
    "rotatedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "oauth_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_capabilities" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "socialAccountId" UUID NOT NULL,
    "key" VARCHAR(100) NOT NULL,
    "status" "CapabilityStatus" NOT NULL,
    "available" BOOLEAN NOT NULL DEFAULT false,
    "requiredScopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "missingScopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "restrictions" JSONB NOT NULL DEFAULT '[]',
    "reason" TEXT,
    "sourceUrl" TEXT NOT NULL,
    "sourceVerifiedAt" DATE NOT NULL,
    "checkedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "account_capabilities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_assets" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "uploadedById" UUID NOT NULL,
    "kind" "MediaKind" NOT NULL,
    "state" "MediaState" NOT NULL DEFAULT 'UPLOADING',
    "originalName" VARCHAR(500) NOT NULL,
    "storageKey" TEXT NOT NULL,
    "declaredMimeType" VARCHAR(255),
    "detectedMimeType" VARCHAR(255),
    "sha256" CHAR(64),
    "sizeBytes" BIGINT,
    "probeData" JSONB,
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "media_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_variants" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "mediaAssetId" UUID NOT NULL,
    "variantKey" VARCHAR(160) NOT NULL,
    "state" "MediaState" NOT NULL DEFAULT 'INSPECTING',
    "storageKey" TEXT,
    "mimeType" VARCHAR(255),
    "sha256" CHAR(64),
    "sizeBytes" BIGINT,
    "width" INTEGER,
    "height" INTEGER,
    "fps" DOUBLE PRECISION,
    "durationMs" INTEGER,
    "videoCodec" VARCHAR(80),
    "audioCodec" VARCHAR(80),
    "processingPlan" JSONB NOT NULL,
    "errorCode" VARCHAR(100),
    "errorMessage" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "media_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_items" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "brandId" UUID NOT NULL,
    "createdById" UUID NOT NULL,
    "sourceMediaId" UUID,
    "status" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "title" VARCHAR(500),
    "text" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "content_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_variants" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "contentItemId" UUID NOT NULL,
    "socialAccountId" UUID NOT NULL,
    "kind" "ContentKind" NOT NULL,
    "title" VARCHAR(500),
    "text" TEXT NOT NULL DEFAULT '',
    "platformFields" JSONB NOT NULL DEFAULT '{}',
    "validationErrors" JSONB NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "content_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publishing_jobs" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "contentItemId" UUID NOT NULL,
    "requestedById" UUID NOT NULL,
    "status" "PublishingJobStatus" NOT NULL DEFAULT 'DRAFT',
    "correlationId" VARCHAR(200) NOT NULL,
    "scheduledAt" TIMESTAMPTZ(3),
    "requestedZone" VARCHAR(100),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "publishing_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publishing_targets" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "publishingJobId" UUID NOT NULL,
    "contentVariantId" UUID NOT NULL,
    "socialAccountId" UUID NOT NULL,
    "status" "PublishingTargetStatus" NOT NULL DEFAULT 'DRAFT',
    "stateVersion" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" VARCHAR(200) NOT NULL,
    "scheduledAt" TIMESTAMPTZ(3),
    "nextAttemptAt" TIMESTAMPTZ(3),
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "lastErrorCategory" VARCHAR(100),
    "lastErrorMessage" TEXT,
    "publishedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "publishing_targets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publishing_attempts" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "publishingTargetId" UUID NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "status" "PublishingAttemptStatus" NOT NULL,
    "startedAt" TIMESTAMPTZ(3) NOT NULL,
    "completedAt" TIMESTAMPTZ(3),
    "providerRequestId" VARCHAR(300),
    "errorCategory" VARCHAR(100),
    "errorCode" VARCHAR(200),
    "errorMessage" TEXT,
    "retryable" BOOLEAN NOT NULL DEFAULT false,
    "retryAt" TIMESTAMPTZ(3),
    "redactedMetadata" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "publishing_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_posts" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "socialAccountId" UUID NOT NULL,
    "publishingTargetId" UUID,
    "platformPostId" TEXT NOT NULL,
    "platformUrl" TEXT,
    "contentKind" "ContentKind" NOT NULL,
    "publishedAt" TIMESTAMPTZ(3) NOT NULL,
    "lastSyncedAt" TIMESTAMPTZ(3),
    "rawPayload" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "platform_posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "comment_threads" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "socialAccountId" UUID NOT NULL,
    "platformPostRecordId" UUID,
    "platformThreadId" TEXT NOT NULL,
    "lastActivityAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "comment_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "comments" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "socialAccountId" UUID NOT NULL,
    "platformPostRecordId" UUID,
    "commentThreadId" UUID,
    "parentCommentId" UUID,
    "platformCommentId" TEXT NOT NULL,
    "interactionType" "InteractionType" NOT NULL DEFAULT 'COMMENT',
    "authorPlatformId" TEXT NOT NULL,
    "authorName" VARCHAR(500) NOT NULL,
    "text" TEXT NOT NULL,
    "publishedAt" TIMESTAMPTZ(3) NOT NULL,
    "providerUpdatedAt" TIMESTAMPTZ(3),
    "likeCount" INTEGER,
    "status" "CommentStatus" NOT NULL DEFAULT 'VISIBLE',
    "providerState" VARCHAR(100),
    "answeredAt" TIMESTAMPTZ(3),
    "manuallyFlagged" BOOLEAN NOT NULL DEFAULT false,
    "needsReview" BOOLEAN NOT NULL DEFAULT false,
    "rawPlatformPayload" JSONB,
    "payloadVersion" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_provider_configs" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "providerType" VARCHAR(100) NOT NULL,
    "endpoint" TEXT,
    "model" VARCHAR(200) NOT NULL,
    "temperature" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "maxOutputTokens" INTEGER NOT NULL DEFAULT 1000,
    "timeoutMs" INTEGER NOT NULL DEFAULT 30000,
    "credentialCiphertext" BYTEA,
    "credentialNonce" BYTEA,
    "credentialTag" BYTEA,
    "wrappedDataKey" BYTEA,
    "keyVersion" VARCHAR(100),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "monthlyBudgetMicros" BIGINT,
    "budgetCurrency" CHAR(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_provider_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_prompt_versions" (
    "id" UUID NOT NULL,
    "taskType" VARCHAR(100) NOT NULL,
    "version" VARCHAR(100) NOT NULL,
    "systemPromptHash" CHAR(64) NOT NULL,
    "outputSchemaHash" CHAR(64) NOT NULL,
    "template" TEXT NOT NULL,
    "outputSchema" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_prompt_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_analyses" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "commentId" UUID NOT NULL,
    "providerConfigId" UUID NOT NULL,
    "promptVersionId" UUID NOT NULL,
    "taskType" VARCHAR(100) NOT NULL,
    "status" "AIAnalysisStatus" NOT NULL DEFAULT 'QUEUED',
    "provider" VARCHAR(100) NOT NULL,
    "model" VARCHAR(200) NOT NULL,
    "inputHash" CHAR(64) NOT NULL,
    "output" JSONB,
    "classifications" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sentiment" VARCHAR(40),
    "confidence" DOUBLE PRECISION,
    "toxicity" DOUBLE PRECISION,
    "spamProbability" DOUBLE PRECISION,
    "needsReview" BOOLEAN,
    "recommendedAction" VARCHAR(80),
    "failureReason" TEXT,
    "providerRequestId" VARCHAR(300),
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "durationMs" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ai_analyses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_tool_requests" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "commentId" UUID NOT NULL,
    "aiAnalysisId" UUID NOT NULL,
    "tool" VARCHAR(100) NOT NULL,
    "arguments" JSONB NOT NULL,
    "status" "AIToolRequestStatus" NOT NULL DEFAULT 'PROPOSED',
    "expiresAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ai_tool_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_usage_records" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "providerConfigId" UUID NOT NULL,
    "taskType" VARCHAR(100) NOT NULL,
    "provider" VARCHAR(100) NOT NULL,
    "model" VARCHAR(200) NOT NULL,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "costMicros" BIGINT,
    "currency" CHAR(3),
    "pricingVersion" VARCHAR(100),
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_usage_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "moderation_rules" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "brandId" UUID,
    "socialAccountId" UUID,
    "name" VARCHAR(200) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "conditionTree" JSONB NOT NULL,
    "action" "ModerationActionType" NOT NULL,
    "minimumConfidence" DOUBLE PRECISION,
    "automaticAllowed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "moderation_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "moderation_actions" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "commentId" UUID NOT NULL,
    "aiAnalysisId" UUID,
    "moderationRuleId" UUID,
    "actorUserId" UUID,
    "undoOfActionId" UUID,
    "action" "ModerationActionType" NOT NULL,
    "status" "ModerationActionStatus" NOT NULL DEFAULT 'REQUESTED',
    "reason" TEXT NOT NULL,
    "aiConfidence" DOUBLE PRECISION,
    "capabilitySnapshot" JSONB NOT NULL,
    "idempotencyKey" VARCHAR(200) NOT NULL,
    "providerRequestId" VARCHAR(300),
    "providerResult" JSONB,
    "reversible" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(3),

    CONSTRAINT "moderation_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "platformId" UUID NOT NULL,
    "socialAccountId" UUID,
    "providerEventId" TEXT,
    "deduplicationKey" CHAR(64) NOT NULL,
    "bodySha256" CHAR(64) NOT NULL,
    "signatureVersion" VARCHAR(100),
    "signatureVerified" BOOLEAN NOT NULL DEFAULT false,
    "providerOccurredAt" TIMESTAMPTZ(3),
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processingStatus" "WebhookProcessingStatus" NOT NULL DEFAULT 'RECEIVED',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "rawPayload" JSONB,
    "processedAt" TIMESTAMPTZ(3),

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_cursors" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "socialAccountId" UUID NOT NULL,
    "resource" VARCHAR(100) NOT NULL,
    "cursor" TEXT,
    "highWaterAt" TIMESTAMPTZ(3),
    "lastSyncedAt" TIMESTAMPTZ(3),
    "nextSyncAt" TIMESTAMPTZ(3),
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sync_cursors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "aggregateType" VARCHAR(100) NOT NULL,
    "aggregateId" UUID NOT NULL,
    "correlationId" VARCHAR(200) NOT NULL,
    "causationId" VARCHAR(200),
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMPTZ(3),
    "claimedBy" VARCHAR(200),
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "publishedAt" TIMESTAMPTZ(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "metric_definitions" (
    "id" UUID NOT NULL,
    "platformSlug" VARCHAR(40) NOT NULL,
    "providerMetric" VARCHAR(160) NOT NULL,
    "normalizedName" VARCHAR(160),
    "unit" VARCHAR(40) NOT NULL,
    "scope" VARCHAR(80) NOT NULL,
    "definition" TEXT NOT NULL,
    "aggregationSafe" BOOLEAN NOT NULL DEFAULT false,
    "definitionVersion" VARCHAR(80) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "metric_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analytics_snapshots" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "socialAccountId" UUID NOT NULL,
    "platformPostId" UUID,
    "metricDefinitionId" UUID NOT NULL,
    "subjectKey" TEXT NOT NULL,
    "windowStart" TIMESTAMPTZ(3),
    "windowEnd" TIMESTAMPTZ(3),
    "observedAt" TIMESTAMPTZ(3) NOT NULL,
    "value" DECIMAL(30,8) NOT NULL,
    "rawPayload" JSONB,

    CONSTRAINT "analytics_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_limit_buckets" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "socialAccountId" UUID,
    "platformSlug" VARCHAR(40) NOT NULL,
    "bucketKey" VARCHAR(300) NOT NULL,
    "quotaType" VARCHAR(100) NOT NULL,
    "limit" BIGINT,
    "remaining" BIGINT,
    "resetAt" TIMESTAMPTZ(3),
    "observedAt" TIMESTAMPTZ(3) NOT NULL,
    "source" VARCHAR(40) NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 1,

    CONSTRAINT "rate_limit_buckets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "actorUserId" UUID,
    "actorType" VARCHAR(40) NOT NULL,
    "action" VARCHAR(160) NOT NULL,
    "resourceType" VARCHAR(100) NOT NULL,
    "resourceId" TEXT,
    "correlationId" VARCHAR(200) NOT NULL,
    "reason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "previousHash" CHAR(64),
    "entryHash" CHAR(64),
    "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "severity" "NotificationSeverity" NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'UNREAD',
    "type" VARCHAR(100) NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "message" TEXT NOT NULL,
    "actionUrl" TEXT,
    "resourceType" VARCHAR(100),
    "resourceId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMPTZ(3),

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "workspaces_slug_key" ON "workspaces"("slug");

-- CreateIndex
CREATE INDEX "workspaces_ownerId_idx" ON "workspaces"("ownerId");

-- CreateIndex
CREATE INDEX "workspace_members_userId_status_idx" ON "workspace_members"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "workspace_members_workspaceId_userId_key" ON "workspace_members"("workspaceId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "brands_workspaceId_name_key" ON "brands"("workspaceId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "brands_workspaceId_id_key" ON "brands"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "platforms_slug_key" ON "platforms"("slug");

-- CreateIndex
CREATE INDEX "social_accounts_workspaceId_brandId_status_idx" ON "social_accounts"("workspaceId", "brandId", "status");

-- CreateIndex
CREATE INDEX "social_accounts_platformId_status_idx" ON "social_accounts"("platformId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_workspaceId_platformId_providerAccountId_key" ON "social_accounts"("workspaceId", "platformId", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_workspaceId_id_key" ON "social_accounts"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_credentials_socialAccountId_key" ON "oauth_credentials"("socialAccountId");

-- CreateIndex
CREATE INDEX "oauth_credentials_workspaceId_accessExpiresAt_idx" ON "oauth_credentials"("workspaceId", "accessExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_credentials_workspaceId_socialAccountId_key" ON "oauth_credentials"("workspaceId", "socialAccountId");

-- CreateIndex
CREATE INDEX "account_capabilities_workspaceId_available_key_idx" ON "account_capabilities"("workspaceId", "available", "key");

-- CreateIndex
CREATE UNIQUE INDEX "account_capabilities_socialAccountId_key_key" ON "account_capabilities"("socialAccountId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "media_assets_storageKey_key" ON "media_assets"("storageKey");

-- CreateIndex
CREATE INDEX "media_assets_workspaceId_state_createdAt_idx" ON "media_assets"("workspaceId", "state", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "media_assets_workspaceId_id_key" ON "media_assets"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "media_variants_storageKey_key" ON "media_variants"("storageKey");

-- CreateIndex
CREATE INDEX "media_variants_workspaceId_state_createdAt_idx" ON "media_variants"("workspaceId", "state", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "media_variants_mediaAssetId_variantKey_key" ON "media_variants"("mediaAssetId", "variantKey");

-- CreateIndex
CREATE INDEX "content_items_workspaceId_brandId_status_updatedAt_idx" ON "content_items"("workspaceId", "brandId", "status", "updatedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "content_items_workspaceId_id_key" ON "content_items"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "content_variants_workspaceId_socialAccountId_updatedAt_idx" ON "content_variants"("workspaceId", "socialAccountId", "updatedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "content_variants_contentItemId_socialAccountId_kind_key" ON "content_variants"("contentItemId", "socialAccountId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "content_variants_workspaceId_id_key" ON "content_variants"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "publishing_jobs_workspaceId_status_scheduledAt_id_idx" ON "publishing_jobs"("workspaceId", "status", "scheduledAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "publishing_jobs_workspaceId_id_key" ON "publishing_jobs"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "publishing_targets_status_scheduledAt_nextAttemptAt_id_idx" ON "publishing_targets"("status", "scheduledAt", "nextAttemptAt", "id");

-- CreateIndex
CREATE INDEX "publishing_targets_workspaceId_socialAccountId_status_sched_idx" ON "publishing_targets"("workspaceId", "socialAccountId", "status", "scheduledAt");

-- CreateIndex
CREATE UNIQUE INDEX "publishing_targets_workspaceId_idempotencyKey_key" ON "publishing_targets"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "publishing_targets_workspaceId_id_key" ON "publishing_targets"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "publishing_attempts_workspaceId_status_startedAt_idx" ON "publishing_attempts"("workspaceId", "status", "startedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "publishing_attempts_publishingTargetId_attemptNumber_key" ON "publishing_attempts"("publishingTargetId", "attemptNumber");

-- CreateIndex
CREATE UNIQUE INDEX "platform_posts_publishingTargetId_key" ON "platform_posts"("publishingTargetId");

-- CreateIndex
CREATE INDEX "platform_posts_workspaceId_publishedAt_id_idx" ON "platform_posts"("workspaceId", "publishedAt" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "platform_posts_socialAccountId_platformPostId_key" ON "platform_posts"("socialAccountId", "platformPostId");

-- CreateIndex
CREATE UNIQUE INDEX "platform_posts_workspaceId_publishingTargetId_key" ON "platform_posts"("workspaceId", "publishingTargetId");

-- CreateIndex
CREATE UNIQUE INDEX "platform_posts_workspaceId_id_key" ON "platform_posts"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "comment_threads_workspaceId_lastActivityAt_id_idx" ON "comment_threads"("workspaceId", "lastActivityAt" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "comment_threads_socialAccountId_platformThreadId_key" ON "comment_threads"("socialAccountId", "platformThreadId");

-- CreateIndex
CREATE UNIQUE INDEX "comment_threads_workspaceId_id_key" ON "comment_threads"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "comments_workspaceId_publishedAt_id_idx" ON "comments"("workspaceId", "publishedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "comments_workspaceId_socialAccountId_status_publishedAt_idx" ON "comments"("workspaceId", "socialAccountId", "status", "publishedAt" DESC);

-- CreateIndex
CREATE INDEX "comments_workspaceId_needsReview_publishedAt_idx" ON "comments"("workspaceId", "needsReview", "publishedAt" DESC);

-- CreateIndex
CREATE INDEX "comments_parentCommentId_idx" ON "comments"("parentCommentId");

-- CreateIndex
CREATE UNIQUE INDEX "comments_socialAccountId_platformCommentId_key" ON "comments"("socialAccountId", "platformCommentId");

-- CreateIndex
CREATE UNIQUE INDEX "comments_workspaceId_id_key" ON "comments"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ai_provider_configs_workspaceId_name_key" ON "ai_provider_configs"("workspaceId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "ai_provider_configs_workspaceId_id_key" ON "ai_provider_configs"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ai_prompt_versions_taskType_version_key" ON "ai_prompt_versions"("taskType", "version");

-- CreateIndex
CREATE INDEX "ai_analyses_workspaceId_status_createdAt_idx" ON "ai_analyses"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ai_analyses_workspaceId_needsReview_createdAt_idx" ON "ai_analyses"("workspaceId", "needsReview", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "ai_analyses_commentId_taskType_inputHash_promptVersionId_pr_key" ON "ai_analyses"("commentId", "taskType", "inputHash", "promptVersionId", "providerConfigId", "model");

-- CreateIndex
CREATE UNIQUE INDEX "ai_analyses_workspaceId_id_key" ON "ai_analyses"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "ai_tool_requests_workspaceId_status_createdAt_idx" ON "ai_tool_requests"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ai_usage_records_workspaceId_occurredAt_provider_model_idx" ON "ai_usage_records"("workspaceId", "occurredAt", "provider", "model");

-- CreateIndex
CREATE INDEX "moderation_rules_workspaceId_enabled_priority_idx" ON "moderation_rules"("workspaceId", "enabled", "priority");

-- CreateIndex
CREATE UNIQUE INDEX "moderation_rules_workspaceId_name_version_key" ON "moderation_rules"("workspaceId", "name", "version");

-- CreateIndex
CREATE UNIQUE INDEX "moderation_rules_workspaceId_id_key" ON "moderation_rules"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "moderation_actions_undoOfActionId_key" ON "moderation_actions"("undoOfActionId");

-- CreateIndex
CREATE INDEX "moderation_actions_workspaceId_status_createdAt_idx" ON "moderation_actions"("workspaceId", "status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "moderation_actions_commentId_createdAt_idx" ON "moderation_actions"("commentId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "moderation_actions_workspaceId_idempotencyKey_key" ON "moderation_actions"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "moderation_actions_workspaceId_undoOfActionId_key" ON "moderation_actions"("workspaceId", "undoOfActionId");

-- CreateIndex
CREATE UNIQUE INDEX "moderation_actions_workspaceId_id_key" ON "moderation_actions"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_deduplicationKey_key" ON "webhook_events"("deduplicationKey");

-- CreateIndex
CREATE INDEX "webhook_events_processingStatus_receivedAt_idx" ON "webhook_events"("processingStatus", "receivedAt");

-- CreateIndex
CREATE INDEX "webhook_events_workspaceId_receivedAt_idx" ON "webhook_events"("workspaceId", "receivedAt" DESC);

-- CreateIndex
CREATE INDEX "sync_cursors_nextSyncAt_failureCount_idx" ON "sync_cursors"("nextSyncAt", "failureCount");

-- CreateIndex
CREATE UNIQUE INDEX "sync_cursors_socialAccountId_resource_key" ON "sync_cursors"("socialAccountId", "resource");

-- CreateIndex
CREATE INDEX "outbox_events_status_availableAt_id_idx" ON "outbox_events"("status", "availableAt", "id");

-- CreateIndex
CREATE INDEX "outbox_events_workspaceId_createdAt_idx" ON "outbox_events"("workspaceId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "metric_definitions_platformSlug_providerMetric_definitionVe_key" ON "metric_definitions"("platformSlug", "providerMetric", "definitionVersion");

-- CreateIndex
CREATE INDEX "analytics_snapshots_workspaceId_metricDefinitionId_subjectK_idx" ON "analytics_snapshots"("workspaceId", "metricDefinitionId", "subjectKey", "observedAt");

-- CreateIndex
CREATE UNIQUE INDEX "analytics_snapshots_socialAccountId_subjectKey_metricDefini_key" ON "analytics_snapshots"("socialAccountId", "subjectKey", "metricDefinitionId", "observedAt", "windowStart", "windowEnd");

-- CreateIndex
CREATE UNIQUE INDEX "rate_limit_buckets_bucketKey_key" ON "rate_limit_buckets"("bucketKey");

-- CreateIndex
CREATE INDEX "rate_limit_buckets_workspaceId_platformSlug_resetAt_idx" ON "rate_limit_buckets"("workspaceId", "platformSlug", "resetAt");

-- CreateIndex
CREATE INDEX "rate_limit_buckets_socialAccountId_quotaType_idx" ON "rate_limit_buckets"("socialAccountId", "quotaType");

-- CreateIndex
CREATE INDEX "audit_logs_workspaceId_occurredAt_id_idx" ON "audit_logs"("workspaceId", "occurredAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_workspaceId_resourceType_resourceId_idx" ON "audit_logs"("workspaceId", "resourceType", "resourceId");

-- CreateIndex
CREATE INDEX "notifications_workspaceId_status_createdAt_idx" ON "notifications"("workspaceId", "status", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brands" ADD CONSTRAINT "brands_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_workspaceId_brandId_fkey" FOREIGN KEY ("workspaceId", "brandId") REFERENCES "brands"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_platformId_fkey" FOREIGN KEY ("platformId") REFERENCES "platforms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_credentials" ADD CONSTRAINT "oauth_credentials_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_credentials" ADD CONSTRAINT "oauth_credentials_workspaceId_socialAccountId_fkey" FOREIGN KEY ("workspaceId", "socialAccountId") REFERENCES "social_accounts"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_capabilities" ADD CONSTRAINT "account_capabilities_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_capabilities" ADD CONSTRAINT "account_capabilities_workspaceId_socialAccountId_fkey" FOREIGN KEY ("workspaceId", "socialAccountId") REFERENCES "social_accounts"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_variants" ADD CONSTRAINT "media_variants_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_variants" ADD CONSTRAINT "media_variants_workspaceId_mediaAssetId_fkey" FOREIGN KEY ("workspaceId", "mediaAssetId") REFERENCES "media_assets"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_items" ADD CONSTRAINT "content_items_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_items" ADD CONSTRAINT "content_items_workspaceId_brandId_fkey" FOREIGN KEY ("workspaceId", "brandId") REFERENCES "brands"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_items" ADD CONSTRAINT "content_items_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_items" ADD CONSTRAINT "content_items_workspaceId_sourceMediaId_fkey" FOREIGN KEY ("workspaceId", "sourceMediaId") REFERENCES "media_assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_variants" ADD CONSTRAINT "content_variants_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_variants" ADD CONSTRAINT "content_variants_workspaceId_contentItemId_fkey" FOREIGN KEY ("workspaceId", "contentItemId") REFERENCES "content_items"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_variants" ADD CONSTRAINT "content_variants_workspaceId_socialAccountId_fkey" FOREIGN KEY ("workspaceId", "socialAccountId") REFERENCES "social_accounts"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_jobs" ADD CONSTRAINT "publishing_jobs_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_jobs" ADD CONSTRAINT "publishing_jobs_workspaceId_contentItemId_fkey" FOREIGN KEY ("workspaceId", "contentItemId") REFERENCES "content_items"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_jobs" ADD CONSTRAINT "publishing_jobs_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_targets" ADD CONSTRAINT "publishing_targets_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_targets" ADD CONSTRAINT "publishing_targets_workspaceId_publishingJobId_fkey" FOREIGN KEY ("workspaceId", "publishingJobId") REFERENCES "publishing_jobs"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_targets" ADD CONSTRAINT "publishing_targets_workspaceId_contentVariantId_fkey" FOREIGN KEY ("workspaceId", "contentVariantId") REFERENCES "content_variants"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_targets" ADD CONSTRAINT "publishing_targets_workspaceId_socialAccountId_fkey" FOREIGN KEY ("workspaceId", "socialAccountId") REFERENCES "social_accounts"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_attempts" ADD CONSTRAINT "publishing_attempts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_attempts" ADD CONSTRAINT "publishing_attempts_workspaceId_publishingTargetId_fkey" FOREIGN KEY ("workspaceId", "publishingTargetId") REFERENCES "publishing_targets"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_posts" ADD CONSTRAINT "platform_posts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_posts" ADD CONSTRAINT "platform_posts_workspaceId_socialAccountId_fkey" FOREIGN KEY ("workspaceId", "socialAccountId") REFERENCES "social_accounts"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_posts" ADD CONSTRAINT "platform_posts_workspaceId_publishingTargetId_fkey" FOREIGN KEY ("workspaceId", "publishingTargetId") REFERENCES "publishing_targets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comment_threads" ADD CONSTRAINT "comment_threads_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comment_threads" ADD CONSTRAINT "comment_threads_workspaceId_socialAccountId_fkey" FOREIGN KEY ("workspaceId", "socialAccountId") REFERENCES "social_accounts"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comment_threads" ADD CONSTRAINT "comment_threads_workspaceId_platformPostRecordId_fkey" FOREIGN KEY ("workspaceId", "platformPostRecordId") REFERENCES "platform_posts"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_workspaceId_socialAccountId_fkey" FOREIGN KEY ("workspaceId", "socialAccountId") REFERENCES "social_accounts"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_workspaceId_platformPostRecordId_fkey" FOREIGN KEY ("workspaceId", "platformPostRecordId") REFERENCES "platform_posts"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_workspaceId_commentThreadId_fkey" FOREIGN KEY ("workspaceId", "commentThreadId") REFERENCES "comment_threads"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_workspaceId_parentCommentId_fkey" FOREIGN KEY ("workspaceId", "parentCommentId") REFERENCES "comments"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_provider_configs" ADD CONSTRAINT "ai_provider_configs_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_analyses" ADD CONSTRAINT "ai_analyses_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_analyses" ADD CONSTRAINT "ai_analyses_workspaceId_commentId_fkey" FOREIGN KEY ("workspaceId", "commentId") REFERENCES "comments"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_analyses" ADD CONSTRAINT "ai_analyses_workspaceId_providerConfigId_fkey" FOREIGN KEY ("workspaceId", "providerConfigId") REFERENCES "ai_provider_configs"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_analyses" ADD CONSTRAINT "ai_analyses_promptVersionId_fkey" FOREIGN KEY ("promptVersionId") REFERENCES "ai_prompt_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_tool_requests" ADD CONSTRAINT "ai_tool_requests_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_tool_requests" ADD CONSTRAINT "ai_tool_requests_workspaceId_commentId_fkey" FOREIGN KEY ("workspaceId", "commentId") REFERENCES "comments"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_tool_requests" ADD CONSTRAINT "ai_tool_requests_workspaceId_aiAnalysisId_fkey" FOREIGN KEY ("workspaceId", "aiAnalysisId") REFERENCES "ai_analyses"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_usage_records" ADD CONSTRAINT "ai_usage_records_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_usage_records" ADD CONSTRAINT "ai_usage_records_workspaceId_providerConfigId_fkey" FOREIGN KEY ("workspaceId", "providerConfigId") REFERENCES "ai_provider_configs"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_rules" ADD CONSTRAINT "moderation_rules_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_rules" ADD CONSTRAINT "moderation_rules_workspaceId_brandId_fkey" FOREIGN KEY ("workspaceId", "brandId") REFERENCES "brands"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_rules" ADD CONSTRAINT "moderation_rules_workspaceId_socialAccountId_fkey" FOREIGN KEY ("workspaceId", "socialAccountId") REFERENCES "social_accounts"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_workspaceId_commentId_fkey" FOREIGN KEY ("workspaceId", "commentId") REFERENCES "comments"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_workspaceId_aiAnalysisId_fkey" FOREIGN KEY ("workspaceId", "aiAnalysisId") REFERENCES "ai_analyses"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_workspaceId_moderationRuleId_fkey" FOREIGN KEY ("workspaceId", "moderationRuleId") REFERENCES "moderation_rules"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_workspaceId_undoOfActionId_fkey" FOREIGN KEY ("workspaceId", "undoOfActionId") REFERENCES "moderation_actions"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_platformId_fkey" FOREIGN KEY ("platformId") REFERENCES "platforms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_workspaceId_socialAccountId_fkey" FOREIGN KEY ("workspaceId", "socialAccountId") REFERENCES "social_accounts"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sync_cursors" ADD CONSTRAINT "sync_cursors_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sync_cursors" ADD CONSTRAINT "sync_cursors_workspaceId_socialAccountId_fkey" FOREIGN KEY ("workspaceId", "socialAccountId") REFERENCES "social_accounts"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_snapshots" ADD CONSTRAINT "analytics_snapshots_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_snapshots" ADD CONSTRAINT "analytics_snapshots_workspaceId_socialAccountId_fkey" FOREIGN KEY ("workspaceId", "socialAccountId") REFERENCES "social_accounts"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_snapshots" ADD CONSTRAINT "analytics_snapshots_workspaceId_platformPostId_fkey" FOREIGN KEY ("workspaceId", "platformPostId") REFERENCES "platform_posts"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_snapshots" ADD CONSTRAINT "analytics_snapshots_metricDefinitionId_fkey" FOREIGN KEY ("metricDefinitionId") REFERENCES "metric_definitions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_limit_buckets" ADD CONSTRAINT "rate_limit_buckets_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_limit_buckets" ADD CONSTRAINT "rate_limit_buckets_workspaceId_socialAccountId_fkey" FOREIGN KEY ("workspaceId", "socialAccountId") REFERENCES "social_accounts"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
