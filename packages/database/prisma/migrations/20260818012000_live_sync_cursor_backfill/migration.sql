INSERT INTO "sync_cursors" (
  "id", "workspaceId", "socialAccountId", "resource", "nextSyncAt", "updatedAt"
)
SELECT gen_random_uuid(), account."workspaceId", account."id", source."resource",
  NOW(), NOW()
FROM "social_accounts" account
INNER JOIN "platforms" platform ON platform."id" = account."platformId"
CROSS JOIN (VALUES
  ('COMMENTS_READ', 'comments'),
  ('ANALYTICS_READ', 'analytics')
) AS source("capabilityKey", "resource")
INNER JOIN "account_capabilities" capability
  ON capability."socialAccountId" = account."id"
  AND capability."key" = source."capabilityKey"
  AND capability."available" = true
WHERE platform."slug" <> 'mock'
  AND account."status" IN ('ACTIVE', 'DEGRADED')
ON CONFLICT ("socialAccountId", "resource") DO NOTHING;
