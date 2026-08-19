# Database Design

PostgreSQL is the business source of truth. Prisma supplies migrations and typed data
access; Redis contains only recoverable coordination/queue state. The executable schema
is `packages/database/prisma/schema.prisma`.

Committed migrations are ordered as follows:

1. `20260817000000_initial_schema` creates the complete baseline schema and constraints.
2. `20260817001000_workspace_rls` installs fail-closed workspace RLS.
3. `20260817002000_outbox_dead_letter` adds the terminal dispatcher state.
4. `20260817003000_auth_sessions` adds normalized identities, hashed server-side
   sessions and append-only authentication events.
5. `20260818000000_ai_moderation_execution` adds durable AI/moderation worker state.
6. `20260818001000_media_processing` adds upload quarantine/inspection state.
7. `20260818002000_moderation_rule_evaluations` adds the deduplicated rule ledger.
8. `20260818003000_oauth_authorization_state` adds single-use OAuth/PKCE state.
9. `20260818004000_platform_catalog` versions the provider catalog.
10. `20260818005000_oauth_refresh_leases` adds recoverable token-refresh ownership.
11. `20260818006000_publishing_provider_checkpoint` stores encrypted resumable state.
12. `20260818007000_provider_quota_ledger` adds deployment quota reservations.
13. `20260818008000_sync_cursor_leases` makes polling cursor claims crash-safe.
14. `20260818009000_general_quota_subjects` covers sync and moderation quota subjects.
15. `20260818010000_comment_review_sources` separates provider/AI/rule review causes.
16. `20260818011000_comment_full_resync` tracks complete comment reconciliation.
17. `20260818012000_live_sync_cursor_backfill` schedules eligible live integrations.
18. `20260818013000_content_variant_thumbnails` adds a workspace-bound, inspected
    thumbnail asset relation to account-specific content variants.
19. `20260818014000_webhook_ingress` isolates Meta callback ingestion.
20. `20260818015000_privacy_lifecycle` adds retention, portable export, delayed deletion
    and non-tenant deletion receipts.
21. `20260818015100_privacy_runtime_grants` makes runtime privileges independent of the
    migration runner while keeping receipts hidden from the API.
22. `20260818015200_worker_heartbeats` adds a global, non-secret worker freshness signal
    that the API can only read and workers can maintain.
23. `20260818015300_ai_provider_guards` constrains provider types, encrypted envelopes,
    numeric ranges and exactly one active provider per workspace.
24. `20260818015400_ai_cost_control` adds versioned model prices and serialized monthly
    cost reservations that are hidden from the API role.

## Conventions

- UUID primary keys; opaque provider IDs are `text`.
- `timestamptz` for instants, UTC in APIs; schedules also retain the requested IANA zone.
- Money is integer micros plus ISO currency; token counts are integers.
- Normalized fields and raw provider JSON are stored separately.
- Mutable business records have `created_at`/`updated_at`; deletion is explicit where
  provider/privacy semantics require a tombstone.
- Every tenant-owned table has `workspace_id`; composite relationships bind child and
  parent to the same workspace.
- User-facing list endpoints use keyset indexes, never unbounded offsets.

## Domain relationships

```text
User ──< WorkspaceMember >── Workspace ──< Brand ──< SocialAccount
                                      │                    │
                                      │                    ├── OAuthCredential (1:1)
                                      │                    └── AccountCapability (*)
                                      │
                                      ├──< MediaAsset ──< MediaVariant
                                      ├──< ContentItem ──< ContentVariant
                                      │         │                 │
                                      │         └── PublishingJob ──< PublishingTarget
                                      │                                  ├──< PublishingAttempt
                                      │                                  └── PlatformPost
                                      │
                                      ├──< CommentThread ──< Comment ──< AIAnalysis
                                      │                              └──< ModerationAction
                                      ├──< WebhookEvent / SyncCursor / OutboxEvent
                                      ├──< AnalyticsSnapshot / AuditLog / Notification
                                      └── RetentionPolicy / PrivacyExport / DeletionRequest
```

## Core tables and constraints

### Identity and tenancy

- `users`: unique original/normalized email, status and Argon2id password hash.
- `user_sessions`: unique HMAC token hash, absolute expiry, last-seen and revocation
  metadata; raw browser tokens are never persisted.
- `auth_events`: append-only login/logout/revocation evidence with hashed network/client
  fingerprints and no raw IP address or user-agent value.
- `workspaces`: unique slug, owner reference and default IANA timezone.
- `workspace_members`: unique `(workspace_id, user_id)`, one role, membership status.
- `brands`: unique normalized name per workspace and optional versioned response profile.

The owner is also represented as a membership so normal authorization has one source.
Ownership transfer is transactional.

### Accounts and credentials

- `platforms` is a small global catalog keyed by stable slug.
- `social_accounts` is unique by `(platform_id, provider_account_id)` for a given
  connection policy and carries workspace/brand, account type, health and sync state.
- `oauth_credentials` is one-to-one with an account and stores ciphertext, IV/nonce,
  authentication tag, wrapped data key and key version—not plaintext. Refresh claim
  owner/time, attempt count, next-attempt time and safe error fields provide recoverable
  `SKIP LOCKED` worker leases without putting tokens in Redis.
- `oauth_authorization_states` stores a SHA-256 state digest and encrypted PKCE verifier
  for ten minutes. Claim and consume timestamps make callbacks single-use; the raw
  state and verifier never enter the database.
- `account_capabilities` stores one effective capability per account with status,
  reason, required/granted scopes, evidence/version and last verification timestamp.

An account is never identified only by `platform`; multiple rows per platform are the
normal case. Disconnect first attempts official provider revocation and then deletes
the local credential envelope transactionally while retaining a non-secret audit fact.

### Content and media

- `media_assets` contains immutable source metadata, quarantine/readiness state, hashes
  and storage key.
- `media_variants` is unique by asset and versioned variant key; original and generated
  outputs store independent probe/hash evidence. `processingPlan` binds every FFmpeg
  output to its source SHA-256 and immutable YouTube, Meta or Instagram plan.
- `content_items` belongs to a brand and stores master state plus optimistic `version`.
- `content_variants` belongs to a content item and account target; provider fields are
  JSON validated by the adapter-specific schema before publish. Its optional thumbnail
  relation uses the same composite workspace key as all media references, so an ID from
  another tenant can never be attached.

### Publishing

- `publishing_jobs` stores intent and aggregate status. Its workspace-scoped request
  idempotency key rejects key reuse with different content, schedule, timezone or user.
- `publishing_targets` stores the actual account/variant schedule and state. A unique
  `(workspace_id, idempotency_key)` prevents duplicate intent. Its four all-or-none
  provider-state columns hold an authenticated encrypted resumable-operation checkpoint;
  the plaintext or upload capability is never queryable from the database.
- `publishing_attempts` is append-only for a target and records classification, retry
  scheduling, redacted provider request ID and response metadata.
- `platform_posts` uniquely maps `(social_account_id, platform_post_id)` and may link to
  a target. This mapping is checked before any uncertain retry.

Status transition code uses compare-and-swap on `state_version`. `PARTIALLY_PUBLISHED`
is derived when published and failed/cancelled targets coexist.

### Community and AI

- `comment_threads` maps provider conversation/thread IDs.
- `comments` is unique by `(social_account_id, platform_comment_id)`, supports a
  same-workspace parent, tombstones, source versions, searchable text and raw payload.
- `ai_prompt_versions` is immutable and stores template/output-schema hashes.
- `ai_analyses` is append-only per comment/task/input/prompt and stores model/provider,
  immutable `inputSnapshot`/`brandPolicy` JSON objects, validated output, scores and
  usage. The worker never re-reads mutable comment or brand text to execute a queued
  analysis; terminal snapshots are cleared by the AI-payload retention policy.
- `ai_provider_configs` stores the active adapter/model, encrypted credential envelope,
  dated input/output price and an optional same-currency monthly hard budget.
- `ai_budget_reservations` atomically reserves a conservative paid-call ceiling per
  analysis/UTC month and reconciles it to frozen-version actual usage. Only the
  cross-workspace worker role can access it.
- `ai_usage_records` retains provider-reported tokens plus resolved integer-micro cost,
  currency and immutable pricing version; unknown/unpriced usage remains explicitly
  null rather than zero.
- `ai_tool_requests` stores proposals only; it is not an executable callback.
- `moderation_rules` stores versioned condition trees and action configuration.
- `moderation_rule_evaluations` uniquely records every `(rule, analysis)` outcome and
  optional generated action, preventing duplicate execution after worker retries.
- `moderation_actions` links comment, decision, optional rule/analysis, actor, effective
  capability snapshot, external result and undo relationship.
- `moderation_bulk_previews` stores only hashed, expiring confirmation tokens plus the
  per-item capability snapshot and final multi-status result. A workspace-scoped
  idempotency constraint makes a confirmed batch resumable without duplicate actions.

### Integration and operations

- `webhook_events` is unique by workspace/account/deduplication key, allowing one
  provider delivery to fan out safely when the same provider account is intentionally
  connected to multiple workspaces. It stores verification state, event/body hashes,
  received/provider times and an AES-GCM encrypted, retention-controlled payload.
- `sync_cursors` is unique by account/resource, has explicit claim ownership/versioning,
  and advances transactionally with comment or analytics data.
- `outbox_events` stores versioned domain events, claim state and publication time.
- `provider_quota_buckets` is the worker-only deployment ledger for quotas shared by all
  tenants; an atomic consumed counter is reset only when its configured provider window
  changes. `provider_quota_debits` records tenant-owned idempotent target/attempt debits.
- `rate_limit_buckets.bucket_key` is a tenant-safe status projection and captures
  dimension, observed headers/config, reset, remaining, source and confidence. It never
  exposes the shared deployment bucket key to another workspace.
- `analytics_snapshots` points to an immutable provider/version definition and retains
  provider scope, report window, observation time and bounded raw evidence separately.
  Latest-value queries select one observation per account/subject/provider metric before
  applying only definition-approved aggregation.
- `audit_logs` are append-only, redacted and hash-chain-ready.
- `notifications` store in-app delivery and future channel dispatch state. Optional
  workspace-scoped dedupe keys make recurring worker warnings exactly-once for a given
  credential/token expiry while permitting unrelated repeated notifications.
- `worker_heartbeats` contains process identity/version and freshness only. It has no
  tenant or secret data; stale rows are removed by workers and API access is read-only.
- `workspace_retention_policies` defines bounded category-level expiry and export/backup
  availability. `privacy_exports` and `workspace_deletion_requests` use versioned,
  bounded worker leases. `privacy_deletion_receipts` is deliberately global and stores
  only hashed/minimal completion evidence after its workspace has been cascaded.

## Required indexes

| Query                   | Leading index columns                                                    |
| ----------------------- | ------------------------------------------------------------------------ |
| Inbox by newest         | `workspace_id, published_at DESC, id DESC`                               |
| Inbox by account/status | `workspace_id, social_account_id, status, published_at DESC`             |
| Moderation queue        | `workspace_id, needs_review, published_at DESC` (partial where possible) |
| Scheduled publishing    | `status, scheduled_at, id`                                               |
| Target operations       | `workspace_id, social_account_id, status, scheduled_at`                  |
| Token refresh           | `status, access_expires_at`                                              |
| Outbox claim            | `published_at, available_at, id` (partial unpublished)                   |
| Webhook processing      | `processing_status, received_at`                                         |
| Analytics series        | `workspace_id, metric_definition_id, subject_key, observed_at`           |
| Audit lookup            | `workspace_id, occurred_at DESC, id DESC`                                |

PostgreSQL GIN search indexes are added for normalized comment/content search vectors.
JSON indexes require a measured query and are not added speculatively.

## Row-level security

Application transactions set a validated workspace UUID using a transaction-local
configuration key. Tenant policies compare it to `workspace_id`. The application role
cannot bypass RLS. A separately credentialed migration/maintenance role can, and every
cross-tenant maintenance path is explicit and audited.

RLS complements rather than replaces application predicates. Pool use must reset state;
`SET LOCAL` is issued inside the transaction to avoid leaking tenant context.

The concrete keys are `app.current_workspace_id` and `app.current_user_id`. Repository
transactions set them through parameterized `set_config(..., true)` only after session
and membership validation. Missing or invalid tenant context exposes no tenant rows.

Local Compose initialization creates three separate roles:

- `socialman_owner` owns schema/migrations and is never an application connection;
- `socialman_app` is `NOBYPASSRLS` and backs `DATABASE_URL`;
- `socialman_worker` has intentional `BYPASSRLS` for cross-workspace outbox leasing and
  backs only `WORKER_DATABASE_URL`.

Production must replace all local passwords, limit the worker role to required tables
and network identity, and keep `DATABASE_MIGRATION_URL` out of API/worker environments.

## Migration and deletion rules

Migrations are forward-only in production and tested from an empty database plus the
previous release snapshot. Destructive column removal uses expand/migrate/contract.
Workspace deletion is a state machine and deletion ledger, not one large synchronous
cascade. A seven-day frozen grace state precedes official token revocation, credential
destruction and object cleanup; only then does the transaction cascade relational data.
See [privacy.md](privacy.md) for the exact export, retention and backup semantics.

At this milestone, Prisma validation and migration/RLS source invariants pass. All 24
migrations were also applied to a disposable empty PostgreSQL 16 cluster. The demo seed
was executed twice without duplicates; the API role saw zero tenant rows without
context, three brands with the correct workspace context and zero with a different
workspace. Real login/session/logout persisted one success and one logout event. The
target PostgreSQL 17 Compose image remains to be exercised when Docker/CI is available.

`npm run db:seed` is explicit demo-only bootstrap. It requires `DEMO_MODE=true`, refuses
`NODE_ENV=production`, uses `DATABASE_MIGRATION_URL`, stores an Argon2id password hash
and never creates real provider credentials. Its deterministic records are upserted so
reruns are safe.

## Backup and retention

Backups use encrypted point-in-time recovery and periodic restore tests. Category-level
retention jobs delete raw webhook/provider/AI bodies earlier than normalized operational
data. OAuth ciphertext is destroyed on disconnect after revocation. Backup deletion is
fulfilled by expiration and documented in the deletion receipt.
