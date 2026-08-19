import { randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import type {
  AIProviderType,
  CommentAnalysis,
  StructuredGenerationResult,
} from "@social-man/ai-core";
import type { TokenEnvelope } from "@social-man/oauth-core";
import { DomainError } from "@social-man/shared";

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
  readonly providerConfigId: string;
  readonly providerType: AIProviderType;
  readonly providerEndpoint: string | null;
  readonly credentialCiphertext: Buffer | null;
  readonly credentialNonce: Buffer | null;
  readonly credentialTag: Buffer | null;
  readonly wrappedDataKey: Buffer | null;
  readonly keyVersion: string | null;
  readonly model: string;
  readonly promptVersion: string;
  readonly temperature: number;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  readonly monthlyBudgetMicros: string | null;
  readonly inputPriceMicrosPerMillion: string | null;
  readonly outputPriceMicrosPerMillion: string | null;
  readonly pricingCurrency: string | null;
  readonly pricingVersion: string | null;
  readonly inputSnapshot: unknown;
  readonly brandPolicy: unknown;
}

interface BudgetConfigRow extends QueryResultRow {
  readonly monthlyBudgetMicros: string | null;
  readonly inputPriceMicrosPerMillion: string | null;
  readonly outputPriceMicrosPerMillion: string | null;
  readonly pricingCurrency: string | null;
  readonly pricingVersion: string | null;
  readonly windowStart: string;
  readonly retryAt: Date;
}

interface BudgetReservationRow extends QueryResultRow {
  readonly id: string;
  readonly reservedMicros: string;
  readonly inputPriceMicrosPerMillion: string;
  readonly outputPriceMicrosPerMillion: string;
  readonly currency: string;
  readonly pricingVersion: string;
}

function ceilDivide(value: bigint, divisor: bigint): bigint {
  return value === 0n ? 0n : (value + divisor - 1n) / divisor;
}

function pricedCost(
  inputTokens: number,
  outputTokens: number,
  inputPriceMicrosPerMillion: string,
  outputPriceMicrosPerMillion: string,
): bigint {
  return ceilDivide(
    BigInt(inputTokens) * BigInt(inputPriceMicrosPerMillion) +
      BigInt(outputTokens) * BigInt(outputPriceMicrosPerMillion),
    1_000_000n,
  );
}

function stringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`AI analysis ${field} is not an object`);
  }
  return value as Record<string, unknown>;
}

function requiredString(value: Record<string, unknown>, field: string): string {
  const selected = value[field];
  if (typeof selected !== "string") {
    throw new Error(`AI analysis snapshot field ${field} is missing`);
  }
  return selected;
}

function nullableString(
  value: Record<string, unknown>,
  field: string,
): string | null {
  const selected = value[field];
  if (selected === null) return null;
  if (typeof selected !== "string") {
    throw new Error(`AI analysis snapshot field ${field} is invalid`);
  }
  return selected;
}

function credentialEnvelope(row: AnalysisRow): TokenEnvelope | null {
  const values = [
    row.credentialCiphertext,
    row.credentialNonce,
    row.credentialTag,
    row.wrappedDataKey,
    row.keyVersion,
  ];
  if (values.every((value) => value === null)) return null;
  if (values.some((value) => value === null)) {
    throw new Error("AI provider credential envelope is incomplete");
  }
  if (
    row.credentialCiphertext === null ||
    row.credentialNonce === null ||
    row.credentialTag === null ||
    row.wrappedDataKey === null ||
    row.keyVersion === null
  ) {
    throw new Error("AI provider credential envelope is incomplete");
  }
  return {
    accessToken: {
      ciphertext: new Uint8Array(row.credentialCiphertext),
      nonce: new Uint8Array(row.credentialNonce),
      tag: new Uint8Array(row.credentialTag),
    },
    refreshToken: null,
    wrappedDataKey: new Uint8Array(row.wrappedDataKey),
    keyVersion: row.keyVersion,
  };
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
            config."id"::text AS "providerConfigId", config."providerType",
            config."endpoint" AS "providerEndpoint", config."model",
            config."credentialCiphertext", config."credentialNonce",
            config."credentialTag", config."wrappedDataKey", config."keyVersion",
            prompt."version" AS "promptVersion",
            config."temperature", config."maxOutputTokens", config."timeoutMs",
            config."monthlyBudgetMicros"::text AS "monthlyBudgetMicros",
            config."inputPriceMicrosPerMillion"::text AS "inputPriceMicrosPerMillion",
            config."outputPriceMicrosPerMillion"::text AS "outputPriceMicrosPerMillion",
            config."pricingCurrency", config."pricingVersion",
            analysis."inputSnapshot", analysis."brandPolicy"
          FROM "ai_analyses" AS analysis
          INNER JOIN "ai_provider_configs" AS config ON config."id" = analysis."providerConfigId"
          INNER JOIN "ai_prompt_versions" AS prompt ON prompt."id" = analysis."promptVersionId"
          WHERE analysis."id" = ANY($1::uuid[])
          ORDER BY analysis."id" ASC
        `,
        [claimed.rows.map((row) => row.id)],
      );
      await client.query("COMMIT");
      return rows.rows.map((row) => {
        const input = record(row.inputSnapshot, "inputSnapshot");
        const policy = record(row.brandPolicy, "brandPolicy");
        return {
          id: row.id,
          workspaceId: row.workspaceId,
          commentId: row.commentId,
          stateVersion: row.stateVersion,
          attemptNumber: row.attemptNumber,
          maxAttempts: row.maxAttempts,
          providerConfigId: row.providerConfigId,
          providerType: row.providerType,
          providerEndpoint: row.providerEndpoint,
          credentialEnvelope: credentialEnvelope(row),
          model: row.model,
          promptVersion: row.promptVersion,
          temperature: row.temperature,
          maxOutputTokens: row.maxOutputTokens,
          timeoutMs: row.timeoutMs,
          monthlyBudgetMicros: row.monthlyBudgetMicros,
          inputPriceMicrosPerMillion: row.inputPriceMicrosPerMillion,
          outputPriceMicrosPerMillion: row.outputPriceMicrosPerMillion,
          pricingCurrency: row.pricingCurrency,
          pricingVersion: row.pricingVersion,
          platform: requiredString(input, "platform"),
          authorName: requiredString(input, "authorName"),
          commentText: requiredString(input, "commentText"),
          brandLanguage: requiredString(policy, "language"),
          brandTone: requiredString(policy, "tone"),
          brandRules: [
            ...stringArray(policy["doSay"]).map((rule) => `Do: ${rule}`),
            ...stringArray(policy["dontSay"]).map((rule) => `Do not: ${rule}`),
          ],
          brandSystemPrompt: nullableString(policy, "systemPrompt"),
          brandResponseExamples: stringArray(policy["responseExamples"]),
        };
      });
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async reserveBudget(
    lease: AIAnalysisLease,
    inputTokenUpperBound: number,
  ): Promise<void> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const configured = await client.query<BudgetConfigRow>(
        `
          SELECT "monthlyBudgetMicros"::text AS "monthlyBudgetMicros",
            "inputPriceMicrosPerMillion"::text AS "inputPriceMicrosPerMillion",
            "outputPriceMicrosPerMillion"::text AS "outputPriceMicrosPerMillion",
            "pricingCurrency", "pricingVersion",
            date_trunc('month', NOW() AT TIME ZONE 'UTC')::date::text AS "windowStart",
            (date_trunc('month', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 month')
              AT TIME ZONE 'UTC' AS "retryAt"
          FROM "ai_provider_configs"
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid AND "enabled" = true
          FOR UPDATE
        `,
        [lease.providerConfigId, lease.workspaceId],
      );
      const config = configured.rows[0];
      if (config === undefined) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Configured AI provider is no longer active",
        );
      }
      if (config.monthlyBudgetMicros === null) {
        await client.query("COMMIT");
        return;
      }
      if (
        config.inputPriceMicrosPerMillion === null ||
        config.outputPriceMicrosPerMillion === null ||
        config.pricingCurrency === null ||
        config.pricingVersion === null
      ) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "AI budget requires a complete pricing configuration",
        );
      }
      const existing = await client.query(
        `
          SELECT 1 FROM "ai_budget_reservations"
          WHERE "analysisId" = $1::uuid AND "windowStart" = $2::date
            AND "status" IN ('RESERVED', 'COMPLETED')
        `,
        [lease.id, config.windowStart],
      );
      if (existing.rowCount !== 0) {
        await client.query("COMMIT");
        return;
      }
      const reservedMicros = pricedCost(
        inputTokenUpperBound,
        lease.maxOutputTokens,
        config.inputPriceMicrosPerMillion,
        config.outputPriceMicrosPerMillion,
      );
      const spent = await client.query<
        { readonly totalMicros: string } & QueryResultRow
      >(
        `
          SELECT COALESCE(SUM(
            CASE WHEN "status" = 'COMPLETED'
              THEN COALESCE("actualMicros", "reservedMicros")
              ELSE "reservedMicros"
            END
          ), 0)::text AS "totalMicros"
          FROM "ai_budget_reservations"
          WHERE "providerConfigId" = $1::uuid AND "windowStart" = $2::date
            AND "status" IN ('RESERVED', 'COMPLETED')
        `,
        [lease.providerConfigId, config.windowStart],
      );
      const usedMicros = BigInt(spent.rows[0]?.totalMicros ?? "0");
      if (usedMicros + reservedMicros > BigInt(config.monthlyBudgetMicros)) {
        throw new DomainError("RATE_LIMIT", "Monthly AI budget is exhausted", {
          retryable: true,
          retryAfter: config.retryAt,
        });
      }
      await client.query(
        `
          INSERT INTO "ai_budget_reservations" (
            "id", "workspaceId", "providerConfigId", "analysisId", "windowStart",
            "reservedMicros", "currency", "inputPriceMicrosPerMillion",
            "outputPriceMicrosPerMillion", "pricingVersion"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::date,
            $6::bigint, $7, $8::bigint, $9::bigint, $10)
        `,
        [
          randomUUID(),
          lease.workspaceId,
          lease.providerConfigId,
          lease.id,
          config.windowStart,
          reservedMicros.toString(),
          config.pricingCurrency,
          config.inputPriceMicrosPerMillion,
          config.outputPriceMicrosPerMillion,
          config.pricingVersion,
        ],
      );
      await client.query("COMMIT");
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
      const reservations = await client.query<BudgetReservationRow>(
        `
          SELECT "id"::text AS "id", "reservedMicros"::text AS "reservedMicros",
            "inputPriceMicrosPerMillion"::text AS "inputPriceMicrosPerMillion",
            "outputPriceMicrosPerMillion"::text AS "outputPriceMicrosPerMillion",
            "currency", "pricingVersion"
          FROM "ai_budget_reservations"
          WHERE "analysisId" = $1::uuid AND "workspaceId" = $2::uuid
            AND "status" = 'RESERVED'
          ORDER BY "windowStart" DESC
          LIMIT 1
          FOR UPDATE
        `,
        [lease.id, lease.workspaceId],
      );
      const reservation = reservations.rows[0];
      const actualCostMicros =
        reservation === undefined
          ? null
          : result.usage.inputTokens === null ||
              result.usage.outputTokens === null
            ? BigInt(reservation.reservedMicros)
            : pricedCost(
                result.usage.inputTokens,
                result.usage.outputTokens,
                reservation.inputPriceMicrosPerMillion,
                reservation.outputPriceMicrosPerMillion,
              );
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
      if (reservation !== undefined && actualCostMicros !== null) {
        await client.query(
          `
            UPDATE "ai_budget_reservations"
            SET "actualMicros" = $2::bigint, "status" = 'COMPLETED', "updatedAt" = NOW()
            WHERE "id" = $1::uuid AND "status" = 'RESERVED'
          `,
          [reservation.id, actualCostMicros.toString()],
        );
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
            "inputTokens", "outputTokens", "costMicros", "currency",
            "pricingVersion", "occurredAt"
          )
          SELECT $1::uuid, analysis."workspaceId", analysis."providerConfigId",
            analysis."taskType", $4, $5, $6, $7, $8::bigint, $9, $10, NOW()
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
          actualCostMicros?.toString() ?? null,
          reservation?.currency ?? null,
          reservation?.pricingVersion ?? null,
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
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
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
      if (updated.rowCount === 1 && failure.status !== "QUEUED") {
        await client.query(
          `
            UPDATE "ai_budget_reservations"
            SET "status" = 'RELEASED', "updatedAt" = NOW()
            WHERE "analysisId" = $1::uuid AND "workspaceId" = $2::uuid
              AND "status" = 'RESERVED'
          `,
          [lease.id, lease.workspaceId],
        );
      }
      await client.query("COMMIT");
      return updated.rowCount === 1;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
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
