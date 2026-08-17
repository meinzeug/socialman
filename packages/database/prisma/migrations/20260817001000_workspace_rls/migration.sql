-- Workspace isolation is defense in depth. The API must still authorize every action.
-- Application transactions set both values with SET LOCAL after authenticating the
-- principal and checking membership. Missing settings intentionally expose no tenant
-- rows. Production application roles must not own tables or have BYPASSRLS.

CREATE SCHEMA IF NOT EXISTS "social_man";

CREATE OR REPLACE FUNCTION "social_man"."current_workspace_id"()
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$
  SELECT NULLIF(current_setting('app.current_workspace_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION "social_man"."current_user_id"()
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$
  SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid
$$;

ALTER TABLE "workspaces" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "workspaces" FORCE ROW LEVEL SECURITY;

CREATE POLICY "workspace_member_read"
ON "workspaces"
FOR SELECT
USING (
  "id" = "social_man"."current_workspace_id"()
  OR EXISTS (
    SELECT 1
    FROM "workspace_members" AS membership
    WHERE membership."workspaceId" = "workspaces"."id"
      AND membership."userId" = "social_man"."current_user_id"()
      AND membership."status" = 'ACTIVE'
  )
);

CREATE POLICY "workspace_current_write"
ON "workspaces"
FOR ALL
USING ("id" = "social_man"."current_workspace_id"())
WITH CHECK ("id" = "social_man"."current_workspace_id"());

ALTER TABLE "workspace_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "workspace_members" FORCE ROW LEVEL SECURITY;

CREATE POLICY "membership_self_read"
ON "workspace_members"
FOR SELECT
USING (
  "workspaceId" = "social_man"."current_workspace_id"()
  OR "userId" = "social_man"."current_user_id"()
);

CREATE POLICY "membership_current_workspace_write"
ON "workspace_members"
FOR ALL
USING ("workspaceId" = "social_man"."current_workspace_id"())
WITH CHECK ("workspaceId" = "social_man"."current_workspace_id"());

DO $workspace_rls$
DECLARE
  tenant_table text;
  tenant_tables constant text[] := ARRAY[
    'brands',
    'social_accounts',
    'oauth_credentials',
    'account_capabilities',
    'media_assets',
    'media_variants',
    'content_items',
    'content_variants',
    'publishing_jobs',
    'publishing_targets',
    'publishing_attempts',
    'platform_posts',
    'comment_threads',
    'comments',
    'ai_provider_configs',
    'ai_analyses',
    'ai_tool_requests',
    'ai_usage_records',
    'moderation_rules',
    'moderation_actions',
    'webhook_events',
    'sync_cursors',
    'outbox_events',
    'analytics_snapshots',
    'rate_limit_buckets',
    'audit_logs',
    'notifications'
  ];
BEGIN
  FOREACH tenant_table IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tenant_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tenant_table);
    EXECUTE format(
      'CREATE POLICY workspace_isolation ON %I FOR ALL USING ("workspaceId" = "social_man"."current_workspace_id"()) WITH CHECK ("workspaceId" = "social_man"."current_workspace_id"())',
      tenant_table
    );
  END LOOP;
END
$workspace_rls$;

COMMENT ON FUNCTION "social_man"."current_workspace_id"() IS
  'Returns transaction-local Social MAN workspace context; NULL when unset.';
COMMENT ON FUNCTION "social_man"."current_user_id"() IS
  'Returns transaction-local authenticated user context; NULL when unset.';
