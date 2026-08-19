# Platform Adapter Contract

The executable contract is in `packages/platform-core`. This document defines its
behavioral rules.

## Shape

An adapter provides immutable metadata, a complete declared capability map and optional
grouped operations for publishing, posts, comments, analytics, webhooks and rate limits.
OAuth account connection is a separate `OAuthProvider` boundary because callback state,
PKCE and credential persistence belong to the API rather than normal platform calls. A
missing group means unsupported. Individual capabilities remain granular; comment read,
reply, delete, hide and reactions are never one flag.

Every call carries:

- workspace and social-account IDs;
- request and correlation IDs;
- deadline/cancellation signal;
- idempotency key for external mutations;
- the actor/request provenance needed for audit correlation.

Credentials are supplied to concrete adapters through an injected vault. They are not
part of method DTOs, logs or queue jobs.

## Capability descriptor

```ts
type CapabilityStatus =
  | "SUPPORTED"
  | "RESTRICTED"
  | "UNSUPPORTED"
  | "UNKNOWN";

interface CapabilityDescriptor {
  status: CapabilityStatus;
  requiredScopes: readonly string[];
  restrictions: readonly string[];
  source: { url: string; verifiedAt: string };
}
```

`RESTRICTED` means usable only when its stated conditions are met. `UNKNOWN` is a safe
temporary degradation when runtime scope/role/tier evidence is incomplete. Neither is
treated as supported by an executor.

## Effective capability calculation

The adapter's declared descriptor is intersected with granted OAuth scopes, observed
account type and role, app access/review tier, feature flags, workspace policy and
current platform health/rate budget. The stored account snapshot includes a reason and
verification time. The executor recalculates immediately before an external mutation.

## Publishing rules

- Every request has a stable target idempotency key.
- The adapter validates platform fields/media before network I/O.
- A provider's native idempotency facility is used when available.
- On timeout after request transmission, the adapter returns `OUTCOME_UNKNOWN`; the
  worker reconciles posts/upload status before retrying.
- Provider post/upload IDs and request IDs are returned as soon as known.
- Resumable provider capabilities are checkpointed through the call context before media
  transfer. The worker encrypts and tenant-binds them; adapters never persist secrets.
- Scheduling support means provider-native scheduling only. Social MAN scheduling works
  independently through the queue.

## Comment and moderation rules

Comment DTOs retain provider ID, account/post/thread, author fields, text, timestamps,
parent, engagement, provider state and redacted raw payload. Twitch chat and equivalent
interaction types are explicitly tagged.

`hide`, `delete`, `set moderation state`, `block author` and `like` are separate methods.
An adapter never maps one to another merely to satisfy a generic UI action. Undo is a
separate capability. Batch application operates item-by-item and returns each outcome.

The deployed YouTube adapter implements channel-wide comment/thread pagination, reply,
delete and explicit `published`/`rejected` moderation transitions. It does not call a
generic hide endpoint because YouTube has none. Writes with an ambiguous network or 5xx
outcome are not automatically replayed. Read and write quota requirements are declared
by the adapter and atomically reserved by workers before calling Google.

YouTube Analytics uses authorized v2 `reports.query` requests with the core `day`
dimension. The adapter accepts only an allowlist of documented metrics, validates the
returned header order and every row, and returns explicit provider units and definition
versions. Counts and estimated watch minutes may be summed within their YouTube
definition; averages and percentages may not. The configured daily analytics ceiling is
a Social MAN safety budget, not a claim about the Google Cloud project's live quota.

Video publishing also supports official `thumbnails.set`. The image is a distinct,
inspected content-variant asset (JPEG/PNG, at most 2 MB), never a path embedded in
provider JSON. Social MAN checkpoints the published video identity before thumbnail
transfer, making finalization retry-safe without duplicating the video.

The Meta connection boundary exposes Facebook Pages and Instagram Professional as two
explicit provider choices, even though both currently use Facebook Login for Business.
Each flow exchanges its code and long-lived user token server-side, reads the actually
granted permissions, discovers every eligible Page in one bounded batch, then stores a
separately encrypted Page access token per resulting account. Instagram discovery emits
only a linked `instagram_business_account`; personal/unlinked accounts are never
silently treated as supported. Facebook capabilities additionally require the Page task
returned by `/me/accounts`, not only a nominal OAuth permission.

The deployed Meta adapter currently exposes only operations it executes: Facebook Page
text/image/video/Reel publishing and Instagram JPEG/Reel/video-Story publishing.
Instagram uses the official create-container → status → publish sequence. Facebook
Reels use the official start → remote-media transfer → finish sequence; the provider
upload URL must be HTTPS on the exact `rupload.facebook.com` host before a Page token is
sent. Provider-pulled media URLs expire after one hour. Non-idempotent Graph writes are
checkpointed before dispatch; after a lost response they are never issued again
automatically. Facebook Reels additionally persist encrypted transfer checkpoints, so
safe media transfer can resume without opening a second video session. Facebook Page
Insights stay unavailable in account capability snapshots until its v26 metric catalog
has fixture and approved-account evidence. Meta webhooks verify the exact raw body with
`X-Hub-Signature-256`, split deliveries into deterministic events and persist them
through the isolated ingress process. Comment fallback polling traverses
posts/media, top-level comments and reply edges with a bounded opaque cursor. Reply,
hide/unhide and delete are separate Graph mutations and ambiguous writes are not
replayed. Instagram account Insights ingest the documented daily `views`, `reach` and
`profile_views` series; empty provider data remains empty, and non-additive reach is
definition-tagged rather than summed as views. Owned Instagram Reels additionally
ingest the official lifetime `shares` and `comments` media series in bounded,
round-robin post batches. Those observations retain the platform-post relation and a
separate `POST` scope, so account and lifetime-media values cannot collide. Other media
metrics and Facebook Page Insights stay capability-disabled until their pinned v26
contracts have fixture and approved-account evidence. Valid Meta app, Page and business-use-case usage
headers become percentage-based account rate-limit projections; access tokens and
provider business IDs are never stored in those snapshots. Absent or malformed optional
headers do not invent a fixed quota or fail otherwise successful provider work.

## Error contract

Adapters throw a typed `PlatformError` containing category, retryability, optional
rate-reset time, provider request ID and redacted details. Categories match the public
error taxonomy, plus `OUTCOME_UNKNOWN` for reconciliation. An HTTP 429 is normally a
rate limit; an HTTP 500 is not automatically safe to retry after a mutating request.

## Contract tests

Every adapter runs the shared suite:

1. metadata and every capability key are present;
2. operation groups and reported capabilities agree;
3. account identity is stable and provider IDs remain opaque strings;
4. repeated publish idempotency produces at most one external post;
5. unsupported actions fail before external I/O;
6. cancellation/deadline is honored;
7. provider errors are classified/redacted;
8. comment cursors and webhook IDs deduplicate;
9. mutation results carry audit/provider identifiers.

Live contract cases are opt-in and use isolated provider-owned test accounts. Fixture
tests remain the default development path.
