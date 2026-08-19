ALTER TABLE "ai_analyses"
  ADD COLUMN "inputSnapshot" JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN "brandPolicy" JSONB NOT NULL DEFAULT '{}'::jsonb;

UPDATE "ai_analyses" AS analysis
SET
  "inputSnapshot" = jsonb_build_object(
    'commentId', comment."id"::text,
    'platform', platform."slug",
    'authorName', comment."authorName",
    'commentText', comment."text"
  ),
  "brandPolicy" = jsonb_build_object(
    'language', brand."language",
    'tone', brand."tone",
    'doSay', brand."doSay",
    'dontSay', brand."dontSay",
    'systemPrompt', brand."systemPrompt",
    'responseExamples', brand."responseExamples"
  )
FROM "comments" AS comment
INNER JOIN "social_accounts" AS account ON account."id" = comment."socialAccountId"
INNER JOIN "platforms" AS platform ON platform."id" = account."platformId"
INNER JOIN "brands" AS brand ON brand."id" = account."brandId"
WHERE analysis."commentId" = comment."id";

ALTER TABLE "ai_analyses"
  ADD CONSTRAINT "ai_analyses_inputSnapshot_object_check"
    CHECK (jsonb_typeof("inputSnapshot") = 'object'),
  ADD CONSTRAINT "ai_analyses_brandPolicy_object_check"
    CHECK (jsonb_typeof("brandPolicy") = 'object');
