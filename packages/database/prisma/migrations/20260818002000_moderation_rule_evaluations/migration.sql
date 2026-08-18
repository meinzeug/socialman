CREATE TABLE "moderation_rule_evaluations" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "moderationRuleId" UUID NOT NULL,
  "aiAnalysisId" UUID NOT NULL,
  "moderationActionId" UUID,
  "matched" BOOLEAN NOT NULL,
  "outcome" VARCHAR(80) NOT NULL,
  "evaluatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "moderation_rule_evaluations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "moderation_rule_evaluations_rule_analysis_key"
    UNIQUE ("moderationRuleId", "aiAnalysisId"),
  CONSTRAINT "moderation_rule_evaluations_workspace_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "moderation_rule_evaluations_rule_fkey"
    FOREIGN KEY ("workspaceId", "moderationRuleId")
    REFERENCES "moderation_rules"("workspaceId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "moderation_rule_evaluations_analysis_fkey"
    FOREIGN KEY ("workspaceId", "aiAnalysisId")
    REFERENCES "ai_analyses"("workspaceId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "moderation_rule_evaluations_workspace_evaluated_idx"
  ON "moderation_rule_evaluations" ("workspaceId", "evaluatedAt" DESC);
CREATE INDEX "moderation_rule_evaluations_workspace_matched_outcome_idx"
  ON "moderation_rule_evaluations" ("workspaceId", "matched", "outcome", "evaluatedAt" DESC);

ALTER TABLE "moderation_rule_evaluations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "moderation_rule_evaluations" FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON "moderation_rule_evaluations"
  FOR ALL
  USING ("workspaceId" = "social_man"."current_workspace_id"())
  WITH CHECK ("workspaceId" = "social_man"."current_workspace_id"());
