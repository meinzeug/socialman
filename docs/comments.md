# Unified Comments and Inbox

## Canonical model

```ts
interface UnifiedComment {
  id: CommentId;
  workspaceId: WorkspaceId;
  platform: PlatformSlug;
  interactionType: "COMMENT" | "REPLY" | "LIVE_CHAT";
  platformCommentId: string;
  socialAccountId: AccountId;
  platformPostRecordId: string | null;
  commentThreadId: string | null;
  parentCommentId: CommentId | null;
  authorName: string;
  authorPlatformId: string;
  text: string;
  publishedAt: string;
  providerUpdatedAt: string | null;
  likeCount: number | null;
  status: CommentStatus;
  providerState: string | null;
  answeredAt: string | null;
  manuallyFlagged: boolean;
  providerNeedsReview: boolean;
  aiNeedsReview: boolean;
  ruleNeedsReview: boolean;
  needsReview: boolean;
  rawPlatformPayload: unknown;
}
```

The raw payload is server-only, retention-controlled and excluded from ordinary list
responses. Twitch live chat remains `LIVE_CHAT`; YouTube `HELD_FOR_REVIEW` remains a
moderation state. The model does not invent equivalence.

## Ingestion

Signed webhook events are stored/deduplicated before processing. Poll adapters maintain
one cursor/high-water mark per account/resource and use overlap windows. Comment upsert
is constrained by `(social_account_id, platform_comment_id)`. Provider edits increment
`payload_version`; provider deletion keeps a tombstone so it is not repeatedly imported.

The sync cursor is leased with a compare-and-swap version and advances in the same
transaction as all items in that page. A crash therefore repeats a safe page or commits
both data and position. Provider, AI, rule and manual review causes are stored
independently; the displayed `needsReview` projection cannot be cleared accidentally by
an unrelated source update.

YouTube has no comment webhook or channel-wide `publishedAfter` filter. Its adapter
therefore walks all three official moderation views (`published`, `heldForReview`,
`likelySpam`), traverses every reply page, and stops incremental top-level scans at the
stored high-water timestamp. A configurable full reconciliation (default: daily) finds
late replies on older threads and provider-side state changes. This means those changes
can be delayed until the full pass; the UI must show sync freshness. Quota is reserved
per provider page before I/O, and an exhausted deployment budget defers the lease without
advancing the cursor or failure count.

Facebook and Instagram polling use a bounded opaque cursor with three explicit phases:
account posts/media, top-level comments and each root's replies. Only provider cursors
and IDs enter the cursor; comment text never does. Incremental scans filter the post
edge by the stored high-water timestamp, while the existing daily full reconciliation
catches late replies on older media. Graph replies, hide/unhide and deletes remain
distinct mutations; transport-ambiguous writes fail for human reconciliation and are
not automatically replayed.

## Query model

The MVP uses PostgreSQL full-text search and keyset pagination by `(published_at, id)`.
Filters include workspace-derived brand, account, platform, post/thread, date,
answered/unanswered, status, flags, AI classifications/scores and review state.

The API returns capability descriptors beside each item. Bulk action availability is
the intersection across selected items. Execution returns one result per comment and
never treats a mixed partial result as all-success.

## Privacy and retention

Comment text, names and provider IDs may be personal data. Access is role/brand scoped;
logs use IDs rather than text. Search indexes and AI payloads follow the same deletion
ledger as the source comment. Raw payload retention is shorter than normalized inbox
state and respects platform-specific policy.

## Current UI/API slice

The protected Inbox endpoint supports bounded search plus review, unanswered and
platform filters and joins only the newest completed AI analysis. Each row includes
effective reply/hide/delete capabilities. The web Inbox can request an analysis,
display scores and a suggested reply, let a moderator edit that reply, and enqueue the
approved response. Durable workspace SSE delivers committed comment, analysis and
moderation events; bounded browser refresh remains the reconnect fallback.
