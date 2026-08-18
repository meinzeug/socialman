import { randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import type {
  AutomationCandidate,
  AutomationDecision,
  AutomationRepository,
} from "./automation-processor.js";

interface CandidateRow extends QueryResultRow {
  readonly workspaceId: string;
  readonly ruleId: string;
  readonly ruleName: string;
  readonly aiAnalysisId: string;
  readonly commentId: string;
  readonly socialAccountId: string;
  readonly action: AutomationCandidate["action"];
  readonly conditionTree: unknown;
  readonly minimumConfidence: number | null;
  readonly automaticAllowed: boolean;
  readonly capabilityAvailable: boolean;
  readonly confidence: number | null;
  readonly provider: string;
  readonly model: string;
  readonly text: string;
  readonly authorPlatformId: string;
  readonly toxicity: number | null;
  readonly spamProbability: number | null;
  readonly sentiment: string | null;
  readonly classifications: string[];
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original database error.
  }
}

export class PostgresAutomationRepository implements AutomationRepository {
  public constructor(private readonly database: Pool) {}

  public async listCandidates(
    limit: number,
  ): Promise<readonly AutomationCandidate[]> {
    const result = await this.database.query<CandidateRow>(
      `
        SELECT analysis."workspaceId"::text AS "workspaceId", rule."id"::text AS "ruleId",
          rule."name" AS "ruleName", analysis."id"::text AS "aiAnalysisId",
          comment."id"::text AS "commentId", comment."socialAccountId"::text AS "socialAccountId",
          rule."action"::text AS "action", rule."conditionTree", rule."minimumConfidence",
          rule."automaticAllowed", analysis."confidence", analysis."provider", analysis."model",
          comment."text", comment."authorPlatformId", analysis."toxicity",
          analysis."spamProbability", analysis."sentiment", analysis."classifications",
          CASE rule."action"
            WHEN 'HIDE' THEN EXISTS (
              SELECT 1 FROM "account_capabilities" capability
              WHERE capability."socialAccountId" = comment."socialAccountId"
                AND capability."key" = 'COMMENTS_HIDE' AND capability."available"
            )
            WHEN 'DELETE' THEN EXISTS (
              SELECT 1 FROM "account_capabilities" capability
              WHERE capability."socialAccountId" = comment."socialAccountId"
                AND capability."key" = 'COMMENTS_DELETE' AND capability."available"
            )
            ELSE true
          END AS "capabilityAvailable"
        FROM "ai_analyses" analysis
        JOIN "comments" comment ON comment."id" = analysis."commentId"
        JOIN "social_accounts" account ON account."id" = comment."socialAccountId"
        JOIN "moderation_rules" rule ON rule."workspaceId" = analysis."workspaceId"
          AND (rule."brandId" IS NULL OR rule."brandId" = account."brandId")
          AND (rule."socialAccountId" IS NULL OR rule."socialAccountId" = account."id")
        WHERE analysis."status" = 'COMPLETED' AND rule."enabled"
          AND NOT EXISTS (
            SELECT 1 FROM "moderation_rule_evaluations" evaluation
            WHERE evaluation."moderationRuleId" = rule."id"
              AND evaluation."aiAnalysisId" = analysis."id"
          )
        ORDER BY analysis."completedAt" ASC, rule."priority" ASC, rule."id" ASC
        LIMIT $1
      `,
      [limit],
    );
    return result.rows.map((row) => ({
      workspaceId: row.workspaceId,
      ruleId: row.ruleId,
      ruleName: row.ruleName,
      aiAnalysisId: row.aiAnalysisId,
      commentId: row.commentId,
      socialAccountId: row.socialAccountId,
      action: row.action,
      conditionTree: row.conditionTree,
      minimumConfidence: row.minimumConfidence,
      automaticAllowed: row.automaticAllowed,
      capabilityAvailable: row.capabilityAvailable,
      confidence: row.confidence,
      provider: row.provider,
      model: row.model,
      input: {
        text: row.text,
        authorPlatformId: row.authorPlatformId,
        toxicity: row.toxicity,
        spamProbability: row.spamProbability,
        sentiment: row.sentiment,
        classifications: row.classifications,
      },
    }));
  }

  public async recordDecision(
    candidate: AutomationCandidate,
    decision: AutomationDecision,
  ): Promise<boolean> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const createsAction =
        decision.outcome === "PROPOSED" ||
        decision.outcome === "AUTOMATIC_INTERNAL" ||
        decision.outcome === "AUTOMATIC_PLATFORM";
      const actionId = createsAction ? randomUUID() : null;
      const evaluation = await client.query(
        `
          INSERT INTO "moderation_rule_evaluations" (
            "id", "workspaceId", "moderationRuleId", "aiAnalysisId",
            "moderationActionId", "matched", "outcome"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7)
          ON CONFLICT ("moderationRuleId", "aiAnalysisId") DO NOTHING
        `,
        [
          randomUUID(),
          candidate.workspaceId,
          candidate.ruleId,
          candidate.aiAnalysisId,
          actionId,
          decision.matched,
          decision.outcome,
        ],
      );
      if (evaluation.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      if (actionId !== null) {
        const status =
          decision.outcome === "PROPOSED"
            ? "REQUESTED"
            : decision.outcome === "AUTOMATIC_PLATFORM"
              ? "APPROVED"
              : "COMPLETED";
        await client.query(
          `
            INSERT INTO "moderation_actions" (
              "id", "workspaceId", "commentId", "aiAnalysisId", "moderationRuleId",
              "action", "status", "reason", "aiConfidence", "capabilitySnapshot",
              "idempotencyKey", "requestedPayload", "completedAt"
            ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
              $6::"ModerationActionType", $7::"ModerationActionStatus", $8, $9,
              $10::jsonb, $11, '{}'::jsonb,
              CASE WHEN $7 = 'COMPLETED' THEN NOW() ELSE NULL END)
          `,
          [
            actionId,
            candidate.workspaceId,
            candidate.commentId,
            candidate.aiAnalysisId,
            candidate.ruleId,
            candidate.action,
            status,
            `Rule ${candidate.ruleName} matched`,
            candidate.confidence,
            JSON.stringify({
              available: candidate.capabilityAvailable,
              evaluatedAt: new Date().toISOString(),
            }),
            `automation:${candidate.ruleId}:${candidate.aiAnalysisId}`,
          ],
        );
        await client.query(
          `
            UPDATE "comments" SET
              "ruleNeedsReview" = NOT (
                $2 = 'AUTOMATIC_INTERNAL' AND $3 = 'IGNORE'
              ),
              "needsReview" = "manuallyFlagged" OR "providerNeedsReview"
                OR "aiNeedsReview" OR NOT (
                  $2 = 'AUTOMATIC_INTERNAL' AND $3 = 'IGNORE'
                ),
              "updatedAt" = NOW()
            WHERE "id" = $1::uuid
          `,
          [candidate.commentId, decision.outcome, candidate.action],
        );
        await client.query(
          `
            INSERT INTO "outbox_events" (
              "id", "workspaceId", "name", "schemaVersion", "aggregateType",
              "aggregateId", "correlationId", "payload"
            ) VALUES ($1::uuid, $2::uuid, 'moderation.requested', 1,
              'moderation_action', $3::uuid, $3::text, $4::jsonb)
          `,
          [
            randomUUID(),
            candidate.workspaceId,
            actionId,
            JSON.stringify({
              moderationActionId: actionId,
              commentId: candidate.commentId,
              action: candidate.action,
              automatic: decision.outcome !== "PROPOSED",
            }),
          ],
        );
      } else if (decision.matched) {
        await client.query(
          `UPDATE "comments" SET "ruleNeedsReview" = true,
            "needsReview" = true, "updatedAt" = NOW() WHERE "id" = $1::uuid`,
          [candidate.commentId],
        );
      }
      if (decision.matched || decision.outcome === "INVALID_RULE") {
        await client.query(
          `
            INSERT INTO "audit_logs" (
              "id", "workspaceId", "actorType", "action", "resourceType", "resourceId",
              "correlationId", "reason", "metadata"
            ) VALUES ($1::uuid, $2::uuid, 'SYSTEM', 'automation.rule_evaluated',
              'comment', $3::uuid, $4, $5, $6::jsonb)
          `,
          [
            randomUUID(),
            candidate.workspaceId,
            candidate.commentId,
            candidate.aiAnalysisId,
            decision.outcome,
            JSON.stringify({
              action: candidate.action,
              aiAnalysisId: candidate.aiAnalysisId,
              automaticAllowed: candidate.automaticAllowed,
              confidence: candidate.confidence,
              matched: decision.matched,
              model: candidate.model,
              provider: candidate.provider,
              ruleId: candidate.ruleId,
              ruleName: candidate.ruleName,
            }),
          ],
        );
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
}
