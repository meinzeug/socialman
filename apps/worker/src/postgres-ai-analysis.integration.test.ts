import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AIAnalysisLease } from "./ai-analysis-processor.js";
import { PostgresAIAnalysisRepository } from "./postgres-ai-analysis-repository.js";

const databaseUrl = process.env["SOCIAL_MAN_TEST_DATABASE_URL"];
const ids = {
  user: "7a100000-0000-4000-8000-000000000001",
  workspace: "7a100000-0000-4000-8000-000000000002",
  brand: "7a100000-0000-4000-8000-000000000003",
  account: "7a100000-0000-4000-8000-000000000004",
  thread: "7a100000-0000-4000-8000-000000000005",
  comment: "7a100000-0000-4000-8000-000000000006",
  provider: "7a100000-0000-4000-8000-000000000007",
  prompt: "7a100000-0000-4000-8000-000000000008",
  analysisOne: "7a100000-0000-4000-8000-000000000009",
  analysisTwo: "7a100000-0000-4000-8000-000000000010",
} as const;

function asRole(url: string, role: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("options", `-c role=${role}`);
  return parsed.toString();
}

function lease(analysisId: string): AIAnalysisLease {
  return {
    id: analysisId,
    workspaceId: ids.workspace,
    commentId: ids.comment,
    stateVersion: 1,
    attemptNumber: 1,
    maxAttempts: 5,
    providerConfigId: ids.provider,
    providerType: "DETERMINISTIC_MOCK",
    providerEndpoint: null,
    credentialEnvelope: null,
    model: "budget-test",
    promptVersion: "budget-v1",
    temperature: 0,
    maxOutputTokens: 1_000,
    timeoutMs: 5_000,
    monthlyBudgetMicros: "2100",
    inputPriceMicrosPerMillion: "1000000",
    outputPriceMicrosPerMillion: "1000000",
    pricingCurrency: "EUR",
    pricingVersion: "integration-2026-08-18",
    platform: "mock",
    authorName: "Budget User",
    commentText: "A bounded test comment",
    brandLanguage: "de",
    brandTone: "neutral",
    brandRules: [],
  };
}

describe.skipIf(databaseUrl === undefined)(
  "PostgreSQL AI budget accounting",
  () => {
    const owner = new Pool({ connectionString: databaseUrl });
    const worker = new Pool({
      connectionString:
        databaseUrl === undefined
          ? undefined
          : asRole(databaseUrl, "socialman_worker"),
    });
    const repository = new PostgresAIAnalysisRepository(worker);

    beforeAll(async () => {
      await owner.query(`DELETE FROM "workspaces" WHERE "id" = $1::uuid`, [
        ids.workspace,
      ]);
      await owner.query(`DELETE FROM "users" WHERE "id" = $1::uuid`, [
        ids.user,
      ]);
      await owner.query(
        `DELETE FROM "ai_prompt_versions" WHERE "id" = $1::uuid`,
        [ids.prompt],
      );
      const platform = await owner.query<{ readonly id: string }>(
        `SELECT "id"::text AS "id" FROM "platforms" WHERE "slug" = 'mock'`,
      );
      const platformId = platform.rows[0]?.id;
      if (platformId === undefined)
        throw new Error("Seeded mock platform is required");
      await owner.query(
        `
          INSERT INTO "users" (
            "id", "email", "normalizedEmail", "displayName", "status", "updatedAt"
          ) VALUES ($1::uuid, 'ai-budget@example.invalid',
            'ai-budget@example.invalid', 'AI Budget Test', 'ACTIVE', NOW())
        `,
        [ids.user],
      );
      await owner.query(
        `
          INSERT INTO "workspaces" ("id", "slug", "name", "ownerId", "updatedAt")
          VALUES ($1::uuid, 'ai-budget-integration', 'AI Budget Integration', $2::uuid, NOW())
        `,
        [ids.workspace, ids.user],
      );
      await owner.query(
        `
          INSERT INTO "brands" ("id", "workspaceId", "name", "updatedAt")
          VALUES ($1::uuid, $2::uuid, 'Budget Brand', NOW())
        `,
        [ids.brand, ids.workspace],
      );
      await owner.query(
        `
          INSERT INTO "social_accounts" (
            "id", "workspaceId", "brandId", "platformId", "providerAccountId",
            "displayName", "accountType", "status", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'budget-account',
            'Budget Account', 'DEMO', 'ACTIVE', NOW())
        `,
        [ids.account, ids.workspace, ids.brand, platformId],
      );
      await owner.query(
        `
          INSERT INTO "comment_threads" (
            "id", "workspaceId", "socialAccountId", "platformThreadId",
            "lastActivityAt", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'budget-thread', NOW(), NOW())
        `,
        [ids.thread, ids.workspace, ids.account],
      );
      await owner.query(
        `
          INSERT INTO "comments" (
            "id", "workspaceId", "socialAccountId", "commentThreadId",
            "platformCommentId", "authorPlatformId", "authorName", "text",
            "publishedAt", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'budget-comment',
            'budget-author', 'Budget User', 'A bounded test comment', NOW(), NOW())
        `,
        [ids.comment, ids.workspace, ids.account, ids.thread],
      );
      await owner.query(
        `
          INSERT INTO "ai_provider_configs" (
            "id", "workspaceId", "name", "providerType", "model", "enabled",
            "monthlyBudgetMicros", "budgetCurrency", "inputPriceMicrosPerMillion",
            "outputPriceMicrosPerMillion", "pricingCurrency", "pricingVersion", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, 'Budget Provider', 'DETERMINISTIC_MOCK',
            'budget-test', true, 2100, 'EUR', 1000000, 1000000, 'EUR',
            'integration-2026-08-18', NOW())
        `,
        [ids.provider, ids.workspace],
      );
      await owner.query(
        `
          INSERT INTO "ai_prompt_versions" (
            "id", "taskType", "version", "systemPromptHash", "outputSchemaHash",
            "template", "outputSchema"
          ) VALUES ($1::uuid, 'COMMENT_ANALYSIS', 'budget-v1', repeat('a', 64),
            repeat('b', 64), 'budget test', '{}'::jsonb)
        `,
        [ids.prompt],
      );
      await owner.query(
        `
          INSERT INTO "ai_analyses" (
            "id", "workspaceId", "commentId", "providerConfigId", "promptVersionId",
            "taskType", "status", "provider", "model", "inputHash", "stateVersion",
            "attemptCount", "processingStartedAt", "updatedAt"
          ) VALUES
            ($1::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid,
              'COMMENT_ANALYSIS', 'PROCESSING', 'DETERMINISTIC_MOCK', 'budget-test',
              repeat('1', 64), 1, 1, NOW(), NOW()),
            ($2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid,
              'COMMENT_ANALYSIS', 'PROCESSING', 'DETERMINISTIC_MOCK', 'budget-test',
              repeat('2', 64), 1, 1, NOW(), NOW())
        `,
        [
          ids.analysisOne,
          ids.analysisTwo,
          ids.workspace,
          ids.comment,
          ids.provider,
          ids.prompt,
        ],
      );
    });

    afterAll(async () => {
      await owner.query(`DELETE FROM "workspaces" WHERE "id" = $1::uuid`, [
        ids.workspace,
      ]);
      await owner.query(`DELETE FROM "users" WHERE "id" = $1::uuid`, [
        ids.user,
      ]);
      await owner.query(
        `DELETE FROM "ai_prompt_versions" WHERE "id" = $1::uuid`,
        [ids.prompt],
      );
      await Promise.all([owner.end(), worker.end()]);
    });

    it("reserves atomically, records actual cost and rejects overspend", async () => {
      const first = lease(ids.analysisOne);
      await repository.reserveBudget(first, 1_000);
      await repository.reserveBudget(first, 1_000);
      expect(
        await owner.query(
          `SELECT 1 FROM "ai_budget_reservations" WHERE "analysisId" = $1::uuid`,
          [ids.analysisOne],
        ),
      ).toMatchObject({ rowCount: 1 });

      await expect(
        repository.reserveBudget(lease(ids.analysisTwo), 1_000),
      ).rejects.toMatchObject({ category: "RATE_LIMIT", retryable: true });

      await expect(
        repository.completeAnalysis(first, {
          output: {
            classifications: ["NORMAL"],
            sentiment: "NEUTRAL",
            toxicity: 0,
            spamProbability: 0,
            confidence: 1,
            needsReview: false,
            recommendedAction: "IGNORE",
            reason: "Integration test",
            suggestedReply: null,
          },
          providerId: "DETERMINISTIC_MOCK",
          model: "budget-test",
          providerRequestId: null,
          finishReason: "stop",
          usage: { inputTokens: 100, outputTokens: 100, totalTokens: 200 },
          durationMs: 1,
        }),
      ).resolves.toBe(true);

      const accounting = await owner.query<{
        readonly actualMicros: string;
        readonly costMicros: string;
        readonly pricingVersion: string;
      }>(
        `
          SELECT reservation."actualMicros"::text AS "actualMicros",
            usage."costMicros"::text AS "costMicros", usage."pricingVersion"
          FROM "ai_budget_reservations" AS reservation
          INNER JOIN "ai_usage_records" AS usage
            ON usage."providerConfigId" = reservation."providerConfigId"
          WHERE reservation."analysisId" = $1::uuid
        `,
        [ids.analysisOne],
      );
      expect(accounting.rows[0]).toEqual({
        actualMicros: "200",
        costMicros: "200",
        pricingVersion: "integration-2026-08-18",
      });
      await expect(
        repository.reserveBudget(lease(ids.analysisTwo), 1_000),
      ).rejects.toMatchObject({ category: "RATE_LIMIT" });
    });
  },
);
