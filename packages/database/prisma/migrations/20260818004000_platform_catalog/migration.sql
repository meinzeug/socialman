INSERT INTO "platforms" (
  "id", "slug", "displayName", "enabled", "adapterVersion", "apiVersion", "updatedAt"
) VALUES
  ('00000000-0000-4000-8000-000000000002'::uuid, 'youtube', 'YouTube', TRUE, '0.1.0', 'v3', CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000003'::uuid, 'instagram', 'Instagram', FALSE, NULL, NULL, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000004'::uuid, 'facebook', 'Facebook', FALSE, NULL, NULL, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000005'::uuid, 'tiktok', 'TikTok', FALSE, NULL, NULL, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000006'::uuid, 'threads', 'Threads', FALSE, NULL, NULL, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000007'::uuid, 'x', 'X', FALSE, NULL, NULL, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000008'::uuid, 'bluesky', 'Bluesky', FALSE, NULL, NULL, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000009'::uuid, 'linkedin', 'LinkedIn', FALSE, NULL, NULL, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000010'::uuid, 'twitch', 'Twitch', FALSE, NULL, NULL, CURRENT_TIMESTAMP)
ON CONFLICT ("slug") DO UPDATE SET
  "displayName" = EXCLUDED."displayName",
  "adapterVersion" = COALESCE("platforms"."adapterVersion", EXCLUDED."adapterVersion"),
  "apiVersion" = COALESCE("platforms"."apiVersion", EXCLUDED."apiVersion"),
  "updatedAt" = CURRENT_TIMESTAMP;
