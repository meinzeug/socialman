ALTER TABLE "comments"
  ADD COLUMN "providerNeedsReview" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "aiNeedsReview" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "ruleNeedsReview" BOOLEAN NOT NULL DEFAULT false;

-- Existing review flags were primarily produced by the AI/demo seed. Preserve
-- them conservatively until a new analysis provides a more precise source.
UPDATE "comments" SET "aiNeedsReview" = "needsReview" WHERE "needsReview" = true;
