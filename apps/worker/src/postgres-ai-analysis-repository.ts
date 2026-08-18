import { randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import type {
  CommentAnalysis,
  StructuredGenerationResult,
} from "@social-man/ai-core";

import type {
  AIAnalysisFailure,
  AIAnalysisLease,
  AIAnalysisRepository,
} from "./ai-analysis-processor.js";

interface AnalysisRow extends QueryResultRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly commentId: string;
  readonly stateVersion: number;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
  readonly providerType: string;
  readonly model: string;
  readonly promptVersion: string;
  readonly temperature: number;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  readonly platform: string;
  readonly authorName: string;
  readonly commentText: string;
  readonly brandLanguage: string;
  readonly brandTone: string;
  readonly doSay: unknown;
  readonly dontSay: unknown;
}

function stringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction error.
  }
}

export class PostgresAIAnalysisRepository implements AIAnalysisRepository {
  public constructor(private readonly database: Pool) {}

  public async claimDueAnalyses(
    workerId: string,
    limit: number,
    staleAfterMs: number,
  ): Promise<readonly AIAnalysisLease[]> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const claimed = await client.query<
        { readonly id: string } & QueryResultRow
      >(
        `
          WITH candidates AS (
            SELECT analysis."id"
            FROM "ai_analyses" AS analysis
            INNER JOIN "ai_provider_configs" AS config
              ON config."id" = analysis."providerConfigId" AND config."enabled" = true
            WHERE (
              analysis."status" = 'QUEUED'
              OR (
                analysis."status" = 'PROCESSING'
                AND analysis."processingStartedAt" < NOW() - ($2::integer * INTERVAL '1 millisecond')
              )
            )
              AND COALESCE(analysis."nextAttemptAt", analysis."createdAt") <= NOW()
              AND analysis."attemptCount" < analysis."maxAttempts"
            ORDER BY COALESCE(analysis."nextAttemptAt", analysis."createdAt") ASC, analysis."id" ASC
            FOR UPDATE OF analysis SKIP LOCKED
            LIMIT $1
          )
          UPDATE "ai_analyses" AS analysis
          SET "status" = 'PROCESSING',
            "stateVersion" = analysis."stateVersion" + 1,
            "attemptCount" = analysis."attemptCount" + 1,
            "processingStartedAt" = NOW(),
            "failureReason" = NULL,
            "updatedAt" = NOW()
          FROM candidates
          WHERE analysis."id" = candidates."id"
          RETURNING analysis."id"::text AS "id"
        `,
        [limit, staleAfterMs],
      );
      if (claimed.rows.length === 0) {
        await client.query("COMMIT");
        return [];
      }
      const rows = await client.query<AnalysisRow>(
        `
          SELECT analysis."id"::text AS "id", analysis."workspaceId"::text AS "workspaceId",
            analysis."commentId"::text AS "commentId", analysis."stateVersion",
            analysis."attemptCount" AS "attemptNumber", analysis."maxAttempts",
            config."providerType", config."model", prompt."version" AS "promptVersion",
            config."temperature", config."maxOutputTokens", config."timeoutMs",
            platform."slug" AS "platform", comment."authorName", comment."text" AS "commentText",
            brand."language" AS "brandLanguage", brand."tone" AS "brandTone",
            brand."doSay", brand."dontSay"
          FROM "ai_analyses" AS analysis
          INNER JOIN "ai_provider_configs" AS config ON config."id" = analysis."providerConfigId"
          INNER JOIN "ai_prompt_versions" AS prompt ON prompt."id" = analysis."promptVersionId"
          INNER JOIN "comments" AS comment ON comment."id" = analysis."commentId"
          INNER JOIN "social_accounts" AS account ON account."id" = comment."socialAccountId"
          INNER JOIN "platforms" AS platform ON platform."id" = account."platformId"
          INNER JOIN "brands" AS brand ON brand."id" = account."brandId"
          WHERE analysis."id" = ANY($1::uuid[])
          ORDER BY analysis."id" ASC
        `,
        [claimed.rows.map((row) => row.id)],
      );
      await client.query("COMMIT");
      return rows.rows.map((row) => ({
        id: row.id,
        workspaceId: row.workspaceId,
        commentId: row.commentId,
        stateVersion: row.stateVersion,
        attemptNumber: row.attemptNumber,
        maxAttempts: row.maxAttempts,
        providerType: row.providerType,
        model: row.model,
        promptVersion: row.promptVersion,
        temperature: row.temperature,
        maxOutputTokens: row.maxOutputTokens,
        timeoutMs: row.timeoutMs,
        platform: row.platform,
        authorName: row.authorName,
        commentText: row.commentText,
        brandLanguage: row.brandLanguage,
        brandTone: row.brandTone,
        brandRules: [
          ...stringArray(row.doSay).map((rule) => `Do: ${rule}`),
          ...stringArray(row.dontSay).map((rule) => `Do not: ${rule}`),
        ],
      }));
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async completeAnalysis(
    lease: AIAnalysisLease,
    result: StructuredGenerationResult<CommentAnalysis>,
  ): Promise<boolean> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const completed = await client.query(
        `
          UPDATE "ai_analyses"
          SET "status" = 'COMPLETED', "output" = $4::jsonb,
            "classifications" = $5::text[], "sentiment" = $6,
            "confidence" = $7, "toxicity" = $8, "spamProbability" = $9,
            "needsReview" = $10, "recommendedAction" = $11,
            "providerRequestId" = $12, "inputTokens" = $13,
            "outputTokens" = $14, "durationMs" = $15,
            "processingStartedAt" = NULL, "nextAttemptAt" = NULL,
            "failureReason" = NULL, "completedAt" = NOW(), "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
            AND "stateVersion" = $3 AND "status" = 'PROCESSING'
        `,
        [
          lease.id,
          lease.workspaceId,
          lease.stateVersion,
          JSON.stringify(result.output),
          [...result.output.classifications],
          result.output.sentiment,
          result.output.confidence,
          result.output.toxicity,
          result.output.spamProbability,
          result.output.needsReview,
          result.output.recommendedAction,
          result.providerRequestId,
          result.usage.inputTokens,
          result.usage.outputTokens,
          result.durationMs,
        ],
      );
      if (completed.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        `UPDATE "comments" SET "aiNeedsReview" = $2,
          "needsReview" = "manuallyFlagged" OR "providerNeedsReview"
            OR "ruleNeedsReview" OR $2,
          "updatedAt" = NOW() WHERE "id" = $1::uuid`,
        [lease.commentId, result.output.needsReview],
      );
      await client.query(
        `
          INSERT INTO "ai_usage_records" (
            "id", "workspaceId", "providerConfigId", "taskType", "provider", "model",
            "inputTokens", "outputTokens", "costMicros", "occurredAt"
          )
          SELECT $1::uuid, analysis."workspaceId", analysis."providerConfigId",
            analysis."taskType", $4, $5, $6, $7, NULL, NOW()
          FROM "ai_analyses" AS analysis WHERE analysis."id" = $2::uuid AND analysis."workspaceId" = $3::uuid
        `,
        [
          randomUUID(),
          lease.id,
          lease.workspaceId,
          result.providerId,
          result.model,
          result.usage.inputTokens,
          result.usage.outputTokens,
        ],
      );
      await this.insertToolRequests(client, lease, result.output);
      await client.query(
        `
          INSERT INTO "outbox_events" (
            "id", "workspaceId", "name", "schemaVersion", "aggregateType", "aggregateId",
            "correlationId", "payload"
          ) VALUES ($1::uuid, $2::uuid, 'comment.ai_analyzed', 1, 'ai_analysis', $3::uuid, $3, $4::jsonb)
        `,
        [
          randomUUID(),
          lease.workspaceId,
          lease.id,
          JSON.stringify({
            aiAnalysisId: lease.id,
            commentId: lease.commentId,
            needsReview: result.output.needsReview,
            recommendedAction: result.output.recommendedAction,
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

  public async failAnalysis(
    lease: AIAnalysisLease,
    failure: AIAnalysisFailure,
  ): Promise<boolean> {
    const updated = await this.database.query(
      `
        UPDATE "ai_analyses"
        SET "status" = $4::"AIAnalysisStatus", "nextAttemptAt" = $5,
          "processingStartedAt" = NULL, "failureReason" = $6, "updatedAt" = NOW(),
          "completedAt" = CASE WHEN $4 = 'QUEUED' THEN NULL ELSE NOW() END
        WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
          AND "stateVersion" = $3 AND "status" = 'PROCESSING'
      `,
      [
        lease.id,
        lease.workspaceId,
        lease.stateVersion,
        failure.status,
        failure.nextAttemptAt,
        `${failure.category}: ${failure.safeMessage}`,
      ],
    );
    return updated.rowCount === 1;
  }

  private async insertToolRequests(
    client: PoolClient,
    lease: AIAnalysisLease,
    output: CommentAnalysis,
  ): Promise<void> {
    const requests: { readonly tool: string; readonly arguments: unknown }[] =
      [];
    if (output.suggestedReply !== null) {
      requests.push({
        tool: "propose_reply",
        arguments: { commentId: lease.commentId, text: output.suggestedReply },
      });
    }
    if (output.recommendedAction === "HIDE") {
      requests.push({
        tool: "request_hide_comment",
        arguments: { commentId: lease.commentId, reason: output.reason },
      });
    } else if (output.recommendedAction === "DELETE") {
      requests.push({
        tool: "request_delete_comment",
        arguments: { commentId: lease.commentId, reason: output.reason },
      });
    } else if (output.needsReview) {
      requests.push({
        tool: "flag_comment",
        arguments: { commentId: lease.commentId, reason: output.reason },
      });
    }
    for (const request of requests) {
      await client.query(
        `
          INSERT INTO "ai_tool_requests" (
            "id", "workspaceId", "commentId", "aiAnalysisId", "tool", "arguments", "status", "expiresAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::jsonb, 'PROPOSED', NOW() + INTERVAL '7 days')
        `,
        [
          randomUUID(),
          lease.workspaceId,
          lease.commentId,
          lease.id,
          request.tool,
          JSON.stringify(request.arguments),
        ],
      );
    }
  }
}
