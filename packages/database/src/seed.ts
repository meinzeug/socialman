import { resolve } from "node:path";

import { config as loadDotenv } from "dotenv";
import { Pool, type PoolClient } from "pg";

import { Argon2idPasswordHasher, normalizeEmail } from "@social-man/auth";

import { createDemoSeedData } from "./seed-data.js";
import { assertDemoSeedAllowed } from "./seed-policy.js";

loadDotenv({
  path: resolve(import.meta.dirname, "../../../.env"),
  quiet: true,
});

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`Missing required demo seed setting: ${name}`);
  }
  return value;
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

async function seedDatabase(
  client: PoolClient,
  email: string,
  passwordHash: string,
): Promise<ReturnType<typeof createDemoSeedData>> {
  const data = createDemoSeedData(new Date());

  await client.query(
    `
      INSERT INTO "users" (
        "id", "email", "normalizedEmail", "displayName", "passwordHash",
        "status", "updatedAt"
      )
      VALUES ($1::uuid, $2, $2, 'Demo Owner', $3, 'ACTIVE', NOW())
      ON CONFLICT ("id") DO UPDATE SET
        "email" = EXCLUDED."email",
        "normalizedEmail" = EXCLUDED."normalizedEmail",
        "displayName" = EXCLUDED."displayName",
        "passwordHash" = EXCLUDED."passwordHash",
        "status" = 'ACTIVE',
        "updatedAt" = NOW()
    `,
    [data.userId, email, passwordHash],
  );
  await client.query(
    `
      INSERT INTO "workspaces" (
        "id", "slug", "name", "defaultTimezone", "moderationMode", "ownerId", "updatedAt"
      )
      VALUES ($1::uuid, 'demo-workspace', 'Social MAN Demo', 'Europe/Berlin', 'ASSIST', $2::uuid, NOW())
      ON CONFLICT ("id") DO UPDATE SET
        "name" = EXCLUDED."name",
        "defaultTimezone" = EXCLUDED."defaultTimezone",
        "moderationMode" = EXCLUDED."moderationMode",
        "ownerId" = EXCLUDED."ownerId",
        "updatedAt" = NOW()
    `,
    [data.workspaceId, data.userId],
  );
  await client.query(
    `
      INSERT INTO "workspace_members" (
        "id", "workspaceId", "userId", "role", "status", "updatedAt"
      )
      VALUES ($1::uuid, $2::uuid, $3::uuid, 'OWNER', 'ACTIVE', NOW())
      ON CONFLICT ("workspaceId", "userId") DO UPDATE SET
        "role" = 'OWNER', "status" = 'ACTIVE', "updatedAt" = NOW()
    `,
    ["b692bf47-8c31-4c59-a14b-5a01702d286e", data.workspaceId, data.userId],
  );
  await client.query(
    `
      INSERT INTO "platforms" (
        "id", "slug", "displayName", "enabled", "adapterVersion", "apiVersion", "updatedAt"
      )
      VALUES ($1::uuid, 'mock', 'Mock Platform', true, '0.1.0', 'mock-v1', NOW())
      ON CONFLICT ("id") DO UPDATE SET
        "displayName" = EXCLUDED."displayName",
        "enabled" = true,
        "adapterVersion" = EXCLUDED."adapterVersion",
        "apiVersion" = EXCLUDED."apiVersion",
        "updatedAt" = NOW()
    `,
    [data.platformId],
  );

  await client.query(
    `
      INSERT INTO "brands" (
        "id", "workspaceId", "name", "description", "language", "tone",
        "doSay", "dontSay", "systemPrompt", "responseExamples", "updatedAt"
      )
      SELECT
        seed."id", $1::uuid, seed."name", seed."description", seed."language",
        seed."tone", seed."doSay", seed."dontSay", seed."systemPrompt",
        seed."responseExamples", NOW()
      FROM jsonb_to_recordset($2::jsonb) AS seed(
        "id" uuid, "name" text, "description" text, "language" text, "tone" text,
        "doSay" jsonb, "dontSay" jsonb, "systemPrompt" text, "responseExamples" jsonb
      )
      ON CONFLICT ("id") DO UPDATE SET
        "name" = EXCLUDED."name", "description" = EXCLUDED."description",
        "language" = EXCLUDED."language", "tone" = EXCLUDED."tone",
        "doSay" = EXCLUDED."doSay", "dontSay" = EXCLUDED."dontSay",
        "systemPrompt" = EXCLUDED."systemPrompt",
        "responseExamples" = EXCLUDED."responseExamples", "updatedAt" = NOW()
    `,
    [data.workspaceId, json(data.brands)],
  );
  await client.query(
    `
      INSERT INTO "social_accounts" (
        "id", "workspaceId", "brandId", "platformId", "providerAccountId",
        "displayName", "username", "accountType", "status", "grantedScopes",
        "lastSyncedAt", "capabilityCheckedAt", "updatedAt"
      )
      SELECT
        seed."id", $1::uuid, seed."brandId", $2::uuid, seed."providerAccountId",
        seed."displayName", seed."username", seed."accountType", 'ACTIVE',
        ARRAY['mock.all'], NOW(), NOW(), NOW()
      FROM jsonb_to_recordset($3::jsonb) AS seed(
        "id" uuid, "brandId" uuid, "providerAccountId" text, "displayName" text,
        "username" text, "accountType" text
      )
      ON CONFLICT ("id") DO UPDATE SET
        "brandId" = EXCLUDED."brandId", "displayName" = EXCLUDED."displayName",
        "username" = EXCLUDED."username", "accountType" = EXCLUDED."accountType",
        "status" = 'ACTIVE', "grantedScopes" = ARRAY['mock.all'],
        "lastSyncedAt" = NOW(), "capabilityCheckedAt" = NOW(), "updatedAt" = NOW()
    `,
    [data.workspaceId, data.platformId, json(data.accounts)],
  );
  await client.query(
    `
      INSERT INTO "account_capabilities" (
        "id", "workspaceId", "socialAccountId", "key", "status", "available",
        "requiredScopes", "missingScopes", "restrictions", "reason", "sourceUrl",
        "sourceVerifiedAt", "checkedAt"
      )
      SELECT
        seed."id", $1::uuid, seed."socialAccountId", seed."key",
        seed."status"::"CapabilityStatus", seed."available", ARRAY[]::text[],
        ARRAY[]::text[], seed."restrictions", seed."reason",
        'https://example.invalid/social-man/mock-platform', DATE '2026-08-17', NOW()
      FROM jsonb_to_recordset($2::jsonb) AS seed(
        "id" uuid, "socialAccountId" uuid, "key" text, "status" text,
        "available" boolean, "restrictions" jsonb, "reason" text
      )
      ON CONFLICT ("id") DO UPDATE SET
        "status" = EXCLUDED."status", "available" = EXCLUDED."available",
        "restrictions" = EXCLUDED."restrictions", "reason" = EXCLUDED."reason",
        "checkedAt" = NOW()
    `,
    [data.workspaceId, json(data.capabilities)],
  );
  await client.query(
    `
      INSERT INTO "content_items" (
        "id", "workspaceId", "brandId", "createdById", "status", "title", "text", "updatedAt"
      )
      SELECT
        seed."id", $1::uuid, seed."brandId", $2::uuid,
        seed."status"::"ContentStatus", seed."title", seed."text", NOW()
      FROM jsonb_to_recordset($3::jsonb) AS seed(
        "id" uuid, "brandId" uuid, "status" text, "title" text, "text" text
      )
      ON CONFLICT ("id") DO UPDATE SET
        "brandId" = EXCLUDED."brandId", "status" = EXCLUDED."status",
        "title" = EXCLUDED."title", "text" = EXCLUDED."text", "updatedAt" = NOW()
    `,
    [data.workspaceId, data.userId, json(data.contentItems)],
  );
  await client.query(
    `
      INSERT INTO "content_variants" (
        "id", "workspaceId", "contentItemId", "socialAccountId", "kind",
        "title", "text", "platformFields", "validationErrors", "updatedAt"
      )
      SELECT
        seed."id", $1::uuid, seed."contentItemId", seed."socialAccountId",
        seed."kind"::"ContentKind", seed."title", seed."text",
        seed."platformFields", '[]'::jsonb, NOW()
      FROM jsonb_to_recordset($2::jsonb) AS seed(
        "id" uuid, "contentItemId" uuid, "socialAccountId" uuid, "kind" text,
        "title" text, "text" text, "platformFields" jsonb
      )
      ON CONFLICT ("id") DO UPDATE SET
        "title" = EXCLUDED."title", "text" = EXCLUDED."text",
        "platformFields" = EXCLUDED."platformFields", "updatedAt" = NOW()
    `,
    [data.workspaceId, json(data.contentVariants)],
  );
  await client.query(
    `
      INSERT INTO "publishing_jobs" (
        "id", "workspaceId", "contentItemId", "requestedById", "status",
        "correlationId", "idempotencyKey", "scheduledAt", "requestedZone", "updatedAt"
      )
      SELECT
        seed."id", $1::uuid, seed."contentItemId", $2::uuid,
        seed."status"::"PublishingJobStatus", seed."correlationId",
        'seed:' || seed."id"::text, seed."scheduledAt", 'Europe/Berlin', NOW()
      FROM jsonb_to_recordset($3::jsonb) AS seed(
        "id" uuid, "contentItemId" uuid, "status" text, "correlationId" text,
        "scheduledAt" timestamptz
      )
      ON CONFLICT ("id") DO UPDATE SET
        "status" = EXCLUDED."status", "scheduledAt" = EXCLUDED."scheduledAt",
        "idempotencyKey" = EXCLUDED."idempotencyKey",
        "updatedAt" = NOW()
    `,
    [data.workspaceId, data.userId, json(data.publishingJobs)],
  );
  await client.query(
    `
      INSERT INTO "publishing_targets" (
        "id", "workspaceId", "publishingJobId", "contentVariantId", "socialAccountId",
        "status", "idempotencyKey", "scheduledAt", "attemptCount", "lastErrorCategory",
        "lastErrorMessage", "publishedAt", "updatedAt"
      )
      SELECT
        seed."id", $1::uuid, seed."publishingJobId", seed."contentVariantId",
        seed."socialAccountId", seed."status"::"PublishingTargetStatus",
        seed."idempotencyKey", seed."scheduledAt", seed."attemptCount",
        seed."lastErrorCategory", seed."lastErrorMessage", seed."publishedAt", NOW()
      FROM jsonb_to_recordset($2::jsonb) AS seed(
        "id" uuid, "publishingJobId" uuid, "contentVariantId" uuid,
        "socialAccountId" uuid, "status" text, "idempotencyKey" text,
        "scheduledAt" timestamptz, "attemptCount" integer,
        "lastErrorCategory" text, "lastErrorMessage" text, "publishedAt" timestamptz
      )
      ON CONFLICT ("id") DO UPDATE SET
        "status" = EXCLUDED."status", "scheduledAt" = EXCLUDED."scheduledAt",
        "attemptCount" = EXCLUDED."attemptCount",
        "lastErrorCategory" = EXCLUDED."lastErrorCategory",
        "lastErrorMessage" = EXCLUDED."lastErrorMessage",
        "publishedAt" = EXCLUDED."publishedAt", "updatedAt" = NOW()
    `,
    [data.workspaceId, json(data.publishingTargets)],
  );
  await client.query(
    `
      INSERT INTO "platform_posts" (
        "id", "workspaceId", "socialAccountId", "publishingTargetId", "platformPostId",
        "platformUrl", "contentKind", "publishedAt", "lastSyncedAt", "rawPayload", "updatedAt"
      )
      SELECT
        seed."id", $1::uuid, seed."socialAccountId", seed."publishingTargetId",
        seed."providerPostId", seed."platformUrl", seed."contentKind"::"ContentKind",
        seed."publishedAt", NOW(), seed."rawPayload", NOW()
      FROM jsonb_to_recordset($2::jsonb) AS seed(
        "id" uuid, "socialAccountId" uuid, "publishingTargetId" uuid,
        "providerPostId" text, "platformUrl" text, "contentKind" text,
        "publishedAt" timestamptz, "rawPayload" jsonb
      )
      ON CONFLICT ("id") DO UPDATE SET
        "platformUrl" = EXCLUDED."platformUrl", "lastSyncedAt" = NOW(),
        "rawPayload" = EXCLUDED."rawPayload", "updatedAt" = NOW()
    `,
    [data.workspaceId, json(data.platformPosts)],
  );
  await client.query(
    `
      INSERT INTO "comment_threads" (
        "id", "workspaceId", "socialAccountId", "platformPostRecordId",
        "platformThreadId", "lastActivityAt", "updatedAt"
      )
      SELECT
        seed."id", $1::uuid, seed."socialAccountId", seed."platformPostRecordId",
        seed."providerThreadId", seed."lastActivityAt", NOW()
      FROM jsonb_to_recordset($2::jsonb) AS seed(
        "id" uuid, "socialAccountId" uuid, "platformPostRecordId" uuid,
        "providerThreadId" text, "lastActivityAt" timestamptz
      )
      ON CONFLICT ("id") DO UPDATE SET
        "lastActivityAt" = EXCLUDED."lastActivityAt", "updatedAt" = NOW()
    `,
    [data.workspaceId, json(data.commentThreads)],
  );
  await client.query(
    `
      INSERT INTO "comments" (
        "id", "workspaceId", "socialAccountId", "platformPostRecordId", "commentThreadId",
        "platformCommentId", "interactionType", "authorPlatformId", "authorName", "text",
        "publishedAt", "likeCount", "status", "answeredAt", "manuallyFlagged",
        "aiNeedsReview", "needsReview", "rawPlatformPayload", "updatedAt"
      )
      SELECT
        seed."id", $1::uuid, seed."socialAccountId", seed."platformPostRecordId",
        seed."commentThreadId", seed."providerCommentId", 'COMMENT',
        seed."authorPlatformId", seed."authorName", seed."text", seed."publishedAt",
        seed."likeCount", 'VISIBLE', seed."answeredAt", seed."manuallyFlagged",
        seed."needsReview", seed."needsReview", seed."rawPayload", NOW()
      FROM jsonb_to_recordset($2::jsonb) AS seed(
        "id" uuid, "socialAccountId" uuid, "platformPostRecordId" uuid,
        "commentThreadId" uuid, "providerCommentId" text, "authorPlatformId" text,
        "authorName" text, "text" text, "publishedAt" timestamptz, "likeCount" integer,
        "answeredAt" timestamptz, "manuallyFlagged" boolean, "needsReview" boolean,
        "rawPayload" jsonb
      )
      ON CONFLICT ("id") DO UPDATE SET
        "text" = EXCLUDED."text", "likeCount" = EXCLUDED."likeCount",
        "answeredAt" = EXCLUDED."answeredAt", "manuallyFlagged" = EXCLUDED."manuallyFlagged",
        "aiNeedsReview" = EXCLUDED."aiNeedsReview", "needsReview" = EXCLUDED."needsReview",
        "rawPlatformPayload" = EXCLUDED."rawPlatformPayload", "updatedAt" = NOW()
    `,
    [data.workspaceId, json(data.comments)],
  );

  await client.query(
    `
      INSERT INTO "ai_provider_configs" (
        "id", "workspaceId", "name", "providerType", "model", "temperature",
        "maxOutputTokens", "timeoutMs", "enabled", "updatedAt"
      )
      VALUES ($1::uuid, $2::uuid, $3, $4, $5, 0, 500, 5000, true, NOW())
      ON CONFLICT ("id") DO UPDATE SET
        "name" = EXCLUDED."name", "providerType" = EXCLUDED."providerType",
        "model" = EXCLUDED."model", "enabled" = true, "updatedAt" = NOW()
    `,
    [
      data.aiProviderConfig["id"],
      data.workspaceId,
      data.aiProviderConfig["name"],
      data.aiProviderConfig["providerType"],
      data.aiProviderConfig["model"],
    ],
  );
  await client.query(
    `
      INSERT INTO "ai_prompt_versions" (
        "id", "taskType", "version", "systemPromptHash", "outputSchemaHash",
        "template", "outputSchema"
      )
      VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::jsonb)
      ON CONFLICT ("id") DO UPDATE SET
        "template" = EXCLUDED."template", "outputSchema" = EXCLUDED."outputSchema"
    `,
    [
      data.aiPromptVersion["id"],
      data.aiPromptVersion["taskType"],
      data.aiPromptVersion["version"],
      data.aiPromptVersion["systemPromptHash"],
      data.aiPromptVersion["outputSchemaHash"],
      data.aiPromptVersion["template"],
      json(data.aiPromptVersion["outputSchema"]),
    ],
  );
  await client.query(
    `
      INSERT INTO "ai_analyses" (
        "id", "workspaceId", "commentId", "providerConfigId", "promptVersionId",
        "taskType", "status", "provider", "model", "inputHash",
        "inputSnapshot", "brandPolicy", "output",
        "classifications", "sentiment", "confidence", "toxicity", "spamProbability",
        "needsReview", "recommendedAction", "inputTokens", "outputTokens",
        "durationMs", "completedAt"
      )
      SELECT
        seed."id", $1::uuid, seed."commentId", $2::uuid, $3::uuid,
        'COMMENT_ANALYSIS', 'COMPLETED', 'DETERMINISTIC_MOCK',
        'social-man-demo-classifier-v1', seed."inputHash", seed."inputSnapshot",
        seed."brandPolicy", seed."output",
        ARRAY(SELECT jsonb_array_elements_text(seed."classifications")),
        seed."sentiment", seed."confidence", seed."toxicity", seed."spamProbability",
        true, seed."recommendedAction", 80, 40, 5, NOW()
      FROM jsonb_to_recordset($4::jsonb) AS seed(
        "id" uuid, "commentId" uuid, "inputHash" text, "inputSnapshot" jsonb,
        "brandPolicy" jsonb, "output" jsonb,
        "classifications" jsonb, "sentiment" text, "confidence" double precision,
        "toxicity" double precision, "spamProbability" double precision,
        "recommendedAction" text
      )
      ON CONFLICT ("id") DO UPDATE SET
        "output" = EXCLUDED."output", "classifications" = EXCLUDED."classifications",
        "inputSnapshot" = EXCLUDED."inputSnapshot", "brandPolicy" = EXCLUDED."brandPolicy",
        "sentiment" = EXCLUDED."sentiment", "confidence" = EXCLUDED."confidence",
        "toxicity" = EXCLUDED."toxicity", "spamProbability" = EXCLUDED."spamProbability",
        "needsReview" = true, "recommendedAction" = EXCLUDED."recommendedAction",
        "completedAt" = NOW()
    `,
    [
      data.workspaceId,
      data.aiProviderConfig["id"],
      data.aiPromptVersion["id"],
      json(data.aiAnalyses),
    ],
  );
  await client.query(
    `
      INSERT INTO "moderation_actions" (
        "id", "workspaceId", "commentId", "aiAnalysisId", "actorUserId", "action",
        "status", "reason", "aiConfidence", "capabilitySnapshot", "idempotencyKey",
        "reversible"
      )
      SELECT
        seed."id", $1::uuid, seed."commentId", seed."aiAnalysisId", NULL,
        seed."action"::"ModerationActionType", 'REQUESTED', seed."reason",
        seed."aiConfidence", '{"mock":true,"humanConfirmationRequired":true}'::jsonb,
        seed."idempotencyKey", false
      FROM jsonb_to_recordset($2::jsonb) AS seed(
        "id" uuid, "commentId" uuid, "aiAnalysisId" uuid, "action" text,
        "reason" text, "aiConfidence" double precision, "idempotencyKey" text
      )
      ON CONFLICT ("id") DO UPDATE SET
        "action" = EXCLUDED."action", "status" = 'REQUESTED',
        "reason" = EXCLUDED."reason", "aiConfidence" = EXCLUDED."aiConfidence"
    `,
    [data.workspaceId, json(data.moderationActions)],
  );
  await client.query(
    `
      INSERT INTO "metric_definitions" (
        "id", "platformSlug", "providerMetric", "normalizedName", "unit", "scope",
        "definition", "aggregationSafe", "definitionVersion"
      )
      SELECT
        seed."id", 'mock', seed."providerMetric", seed."normalizedName", seed."unit",
        seed."scope", seed."definition", seed."aggregationSafe", seed."definitionVersion"
      FROM jsonb_to_recordset($1::jsonb) AS seed(
        "id" uuid, "providerMetric" text, "normalizedName" text, "unit" text,
        "scope" text, "definition" text, "aggregationSafe" boolean,
        "definitionVersion" text
      )
      ON CONFLICT ("id") DO UPDATE SET
        "definition" = EXCLUDED."definition",
        "aggregationSafe" = EXCLUDED."aggregationSafe"
    `,
    [json(data.metricDefinitions)],
  );
  await client.query(
    `
      INSERT INTO "analytics_snapshots" (
        "id", "workspaceId", "socialAccountId", "platformPostId", "metricDefinitionId",
        "subjectKey", "observedAt", "value", "rawPayload"
      )
      SELECT
        seed."id", $1::uuid, seed."socialAccountId", seed."platformPostId",
        seed."metricDefinitionId", seed."subjectKey", seed."observedAt",
        seed."value", seed."rawPayload"
      FROM jsonb_to_recordset($2::jsonb) AS seed(
        "id" uuid, "socialAccountId" uuid, "platformPostId" uuid,
        "metricDefinitionId" uuid, "subjectKey" text, "observedAt" timestamptz,
        "value" numeric, "rawPayload" jsonb
      )
      ON CONFLICT ("id") DO UPDATE SET
        "observedAt" = EXCLUDED."observedAt", "value" = EXCLUDED."value",
        "rawPayload" = EXCLUDED."rawPayload"
    `,
    [data.workspaceId, json(data.analyticsSnapshots)],
  );
  await client.query(
    `
      INSERT INTO "notifications" (
        "id", "workspaceId", "severity", "status", "type", "title", "message", "actionUrl"
      )
      SELECT
        seed."id", $1::uuid, seed."severity"::"NotificationSeverity", 'UNREAD',
        seed."type", seed."title", seed."message", seed."actionUrl"
      FROM jsonb_to_recordset($2::jsonb) AS seed(
        "id" uuid, "severity" text, "type" text, "title" text, "message" text,
        "actionUrl" text
      )
      ON CONFLICT ("id") DO UPDATE SET
        "severity" = EXCLUDED."severity", "status" = 'UNREAD',
        "title" = EXCLUDED."title", "message" = EXCLUDED."message",
        "actionUrl" = EXCLUDED."actionUrl", "readAt" = NULL
    `,
    [data.workspaceId, json(data.notifications)],
  );

  return data;
}

assertDemoSeedAllowed(process.env);
const databaseUrl = requiredEnvironment("DATABASE_MIGRATION_URL");
const parsedDatabaseUrl = new URL(databaseUrl);
if (
  parsedDatabaseUrl.protocol !== "postgresql:" &&
  parsedDatabaseUrl.protocol !== "postgres:"
) {
  throw new Error("DATABASE_MIGRATION_URL must be a PostgreSQL URL");
}
const email = normalizeEmail(requiredEnvironment("DEMO_ADMIN_EMAIL"));
const password = requiredEnvironment("DEMO_ADMIN_PASSWORD");
if (
  Buffer.byteLength(password, "utf8") < 12 ||
  Buffer.byteLength(password, "utf8") > 128
) {
  throw new Error("DEMO_ADMIN_PASSWORD must contain 12 to 128 UTF-8 bytes");
}

const pool = new Pool({
  application_name: "social-man-demo-seed",
  connectionString: databaseUrl,
  connectionTimeoutMillis: 5_000,
  max: 1,
});
const client = await pool.connect();
try {
  const passwordHash = await new Argon2idPasswordHasher().hash(password);
  await client.query("BEGIN");
  const seeded = await seedDatabase(client, email, passwordHash);
  await client.query("COMMIT");
  process.stdout.write(
    `Demo seed ready: ${String(seeded.accounts.length)} accounts, ${String(seeded.platformPosts.length)} posts, ${String(seeded.comments.length)} comments, ${String(seeded.moderationActions.length)} moderation items.\n`,
  );
} catch (error) {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original seed failure.
  }
  process.stderr.write(
    `Demo seed failed (${error instanceof Error ? error.name : "UnknownError"}).\n`,
  );
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
