# Social MAN — Software Concept

Status: Architecture baseline, 2026-08-15  
Audience: product, engineering, security, operations and future integration reviewers

## 1. Vision

Social MAN is a capability-aware social-media operating system for teams that manage
many accounts. It turns one source asset into reviewed platform variants, one set of
connected identities into controlled publishing targets, and supported community
interactions into one operational inbox.

The product normalizes workflows, not provider semantics. A YouTube moderation state
is not renamed into an Instagram hide action, a Twitch chat message is not represented
as a durable VOD comment, and unavailable TikTok comment APIs are not simulated.

## 2. Goals

- Manage any number of accounts per platform inside a workspace and brand hierarchy.
- Publish one master content item through independently tracked platform targets.
- Provide a searchable unified inbox wherever official APIs make it possible.
- Add explainable, provider-independent AI classification and reply assistance.
- Require policy evaluation and audit trails before AI can cause external actions.
- Offer a credential-free demo that exercises the same contracts as live adapters.
- Keep media, storage, queue, AI and platform providers replaceable.
- Make security, privacy and tenant isolation architectural properties, not later add-ons.

## 3. Non-goals

The MVP will not provide every platform, parity with every native studio, ad buying,
social listening across identities the user does not manage, competitor scraping,
mobile apps, white labelling or autonomous high-risk moderation. It will not use
browser automation, stolen/reused cookies, unofficial endpoints or Research APIs for
commercial creator features.

The platform is not a system of record for raw media forever. Retention is configurable,
and provider policy may require refresh or deletion of externally sourced data.

## 4. User roles

| Role      | Core permissions                                                                 |
| --- | --- |
| OWNER     | Workspace lifecycle, billing/security, all administration                        |
| ADMIN     | Members, brands, platform accounts, integrations and settings                    |
| EDITOR    | Create/edit content, media variants, schedule and publish within assigned brands |
| MODERATOR | Read inbox, use AI suggestions and perform allowed moderation actions            |
| VIEWER    | Read dashboards, content, inbox and analytics without mutations                  |

Roles are workspace memberships. Brand/account grants may narrow them. Authorization
is deny-by-default and evaluated server-side from workspace, role, resource and action.

## 5. Primary use cases

1. Connect multiple accounts for the same platform through separate OAuth grants.
2. Upload a source video once, validate it and create platform-compatible variants.
3. Edit captions and metadata per target, then publish immediately or schedule.
4. Observe partial success, diagnose target-specific failures and retry safely.
5. Synchronize supported comments/replies into one searchable inbox.
6. Classify new comments, place risky items in a human review queue and propose replies.
7. Moderate only with actions supported by the account's current effective capabilities.
8. Inspect normalized and raw analytics without falsely equating provider metrics.
9. Audit who or what changed content, credentials, rules or external community state.

## 6. User journeys

### First-run demo

The user creates a local demo workspace. Seed data creates brands, mock accounts,
posts, comments, analytics and failures. The dashboard and complete mock publishing /
inbox / moderation flow work without provider credentials.

### Connect an account

The user chooses a platform and brand. The API creates a one-time OAuth transaction
with PKCE/state where applicable. The callback validates the transaction, exchanges
the code server-side, encrypts credentials, fetches identity and scopes, calculates
effective capabilities and writes an audit event. Failure never exposes tokens.

### Create and publish

The editor uploads media, receives an asynchronous inspection result, edits master
content, selects any number of accounts, reviews generated variants and schedules.
One publishing job owns N independent targets. A success on one target is durable even
if another fails. The aggregate becomes `PARTIALLY_PUBLISHED`, not `FAILED`.

### Inbox and moderation

Webhook or poll events are deduplicated into unified comments. Rules run before AI;
untrusted comment text is passed as data inside a versioned prompt. Validated AI output
may recommend but not execute. The policy engine decides whether to queue, request
confirmation or execute a narrowly authorized reversible action. Every step is audited.

## 7. Feature map

### MVP

- workspace membership and role foundation;
- media upload/inspection and mock variants;
- content composer with per-target variants;
- reliable target-level publishing through Mock, then YouTube and Meta;
- unified inbox, search, filters and manual moderation for supported platforms;
- modular AI classification and reply proposals, starting with an OpenAI-compatible
  HTTP provider and deterministic test provider;
- dashboard, accounts, settings and moderation queue;
- audit log, notifications, cost/usage accounting and demo mode.

### After MVP

TikTok audited publishing, Threads reply polling, X, Bluesky, LinkedIn and Twitch live
chat can be delivered adapter-by-adapter. Approval workflows, richer analytics,
automation, content recycling and media intelligence follow only after the core
reliability and policy model is proven.

## 8. System architecture

Social MAN uses a TypeScript monorepo and a **modular monolith with separate processes**.
Domain code is packaged once; HTTP, scheduled/job and browser workloads deploy
independently. This avoids an early distributed microservice tax while preventing media
or platform calls from blocking web requests.

```text
Browser
  │ HTTPS / SSE
  ▼
apps/web (Next.js) ─────► apps/api (Fastify)
                              │
                   PostgreSQL │ transactional state + outbox
                              ├────► Redis / BullMQ ─────► apps/worker
                              │                              │
                              │                         FFmpeg / AI /
                              │                         platform adapters
                              ▼                              │
                         S3-compatible storage ◄────────────┘

Official platforms ──signed webhooks──► apps/webhook ──reconcile hint──► worker
Official platforms ◄────adapter calls / idempotency──────── worker
```

PostgreSQL is authoritative. Redis is coordination, never the sole source of business
truth. S3-compatible object storage holds media. Transactional outbox records bridge
database commits to BullMQ; inbox/deduplication records protect inbound webhooks.

## 9. Module architecture

```text
apps/
  web/       user interface and BFF-safe browser interactions
  api/       auth, REST API, OAuth callbacks, SSE
  webhook/   isolated raw-body verification, tenant fan-out and inbox dedupe
  worker/    media, publishing, sync, AI and outbox jobs
packages/
  shared/              IDs, errors, events, DTO primitives
  config/              validated environment configuration
  database/            Prisma schema/client, transactions, tenant context
  platform-core/       contracts, capabilities, errors, registry, contract suite
  platform-mock/       deterministic demo adapter
  platform-youtube/    YouTube integration (MVP)
  platform-meta/       Instagram/Facebook integration (MVP)
  ai-core/             provider contract, schemas, usage and policy boundary
  media/               ffprobe/FFmpeg plans and storage abstraction
  queue/               job envelopes, outbox dispatcher and retry rules
  ui/                  accessible shared components
  observability/       logging, trace and metric conventions
```

Platform packages may depend on `platform-core` and shared infrastructure ports, but
domain/application packages never import a concrete adapter. AI providers follow the
same dependency direction.

## 10. Data model

Every tenant-owned root carries `workspace_id`; child lookup paths still include or
verify the workspace. Identifiers are UUIDs internally. Provider IDs remain strings.

Main aggregates:

- identity: `users`, `workspaces`, `workspace_members`, scoped grants;
- brands/accounts: `brands`, `platforms`, `social_accounts`, encrypted
  `oauth_credentials`, `account_capabilities`;
- content/media: `media_assets`, `media_variants`, `content_items`,
  `content_variants`;
- delivery: `publishing_jobs`, `publishing_targets`, `publishing_attempts`,
  `platform_posts`;
- community: `comments`, `comment_threads`, sync cursors;
- intelligence: `ai_provider_configs`, `ai_analyses`, `ai_actions`, usage ledger,
  prompt versions;
- policy: `moderation_rules`, `moderation_actions`;
- integration: `webhook_events`, outbox events, polling cursors, rate-limit buckets;
- reporting/operations: `analytics_snapshots`, `audit_logs`, `notifications`.

Important constraints include `(platform, platform_comment_id, social_account_id)` for
comments, provider event ID for webhook idempotency, content variant uniqueness per
account, and idempotency key uniqueness per publishing target. Raw JSON is retained
separately from normalized columns and governed by retention rules.

The full schema is described in [database.md](database.md).

## 11. Platform adapter architecture

An adapter is an outbound port with grouped optional operations. Unsupported methods
are absent, not implementations that return success. Capabilities carry a status,
requirements, restrictions and provenance. Runtime capability evaluation intersects
adapter support, granted scopes, account type/roles, review tier, feature flags and
current health.

The registry resolves a versioned adapter by platform and never by user input alone.
All calls receive a workspace/account context, deadline, correlation ID and stable
idempotency key. Adapters translate provider errors into typed categories while keeping
redacted diagnostic metadata. See [platform-adapters.md](platform-adapters.md).

## 12. API capability matrix

[platform-capabilities.md](platform-capabilities.md) is authoritative. Each live
adapter release must update that matrix and its source review date. Database snapshots
capture what was effective for an account when an action was requested, so later API
changes do not erase audit context.

## 13. OAuth concept

- OAuth transactions are one-time, short-lived records containing hashed state,
  PKCE verifier material where required, redirect allowlist entry and intended
  workspace/brand/platform; callbacks consume them atomically.
- Tokens are exchanged only by the API and never returned to the browser.
- Credentials use envelope encryption: a random data-encryption key encrypts access
  and refresh token fields with AES-256-GCM; a KMS/secret-manager backed key-encryption
  key wraps it. Ciphertext, nonce, tag and key version are stored separately.
- Refresh jobs acquire an account advisory/distributed lock, rotate refresh tokens
  atomically and preserve no plaintext history.
- Granted scopes, expiry, subject, token type and reauthorization reason are first-class
  fields. Revocation and disconnect remove credentials and enqueue provider cleanup.
- OAuth redirects are exact-match HTTPS URLs outside local development. State, PKCE,
  SameSite cookies, request expiry and replay prevention are required.

Implemented baseline: `oauth-core` owns provider-neutral state and credential-vault
logic; platform packages own authorization URLs and provider HTTP schemas. The API
constructs callbacks from configured `API_BASE_URL`, never forwarded host headers, and
the account UI lists only providers that have both a feature flag and server-side
credentials. The first provider module is YouTube; live Google validation still
requires an approved project and registered callback.

## 14. Publishing pipeline

```text
draft → validation → media ready → publish requested
      → one target per selected account → attempts → platform post
```

`publishing_jobs` summarize intent; `publishing_targets` are the real state machines.
Allowed target transitions are guarded in the domain. Workers lease jobs, re-check
authorization/capabilities, reserve rate budget and call adapters with idempotency keys.
Provider publication IDs are stored before emitting `publish.completed`.

For resumable APIs, adapters checkpoint the provider operation before transmitting media.
The worker encrypts this bounded state with target/workspace authenticated binding and
clears it after confirmed publication. A retry first asks the provider for authoritative
progress and resumes only the missing byte range. Reconciliation consumes the same hard
attempt budget as other retries, preventing an endless uncertain-outcome loop.

Errors are classified as authentication, expired token, rate limit, permission,
platform, validation, media, network or unknown. Only retryable categories enter
bounded exponential backoff with full jitter. A dead-letter record and notification
follow exhaustion. Manual retry creates a new attempt without discarding history.

## 15. Media pipeline

Uploads go directly to quarantined object storage through short-lived presigned URLs.
The API accepts metadata, not the media body. A worker validates magic bytes, size and
declared type, runs `ffprobe` under restricted resources, scans where configured and
rejects polyglots or unsupported streams. The original remains immutable.

Variant planning compares measured codec, dimensions, FPS, audio, aspect ratio,
duration and size to target requirements. FFmpeg runs without network access, under CPU,
memory and wall-clock limits. Output is written to a new object key, validated again,
hashed and promoted from quarantine. Storage access is through an interface compatible
with MinIO, S3, R2 and B2.

## 16. Unified inbox

The inbox exposes one projection of comments, Threads replies, X replies, Bluesky
replies and Twitch chat, but retains `interaction_type` and provider semantics. It
supports cursor pagination, full-text search, platform/account/brand/post/date filters,
response/moderation state, labels, AI classification and manually assigned flags.

Bulk operations first compute the intersection of capabilities across all selected
comments. Mixed selections never execute a partially hidden unsupported action without
an explicit per-item preview.

## 17. Comment synchronization

Verified webhooks are preferred. Their bounded normalized payload is encrypted and
durably recorded before acknowledgment. Workspace, account and deterministic event hash
form the unique deduplication boundary, so one provider installation may safely fan out
to multiple tenants without duplicating work inside a tenant.

Polling uses one cursor per account/resource, overlap windows for eventually consistent
APIs, high-water timestamps and idempotent upserts. The cursor advances only in the
same transaction as persisted items. Edits and deletions produce versions/tombstones.
Backoff respects rate-limit reset headers. TikTok comment polling is not implemented
because no suitable commercial API exists.

## 18. Moderation system

Four modes exist per account or brand:

1. `ASSIST`: analyze only;
2. `SUGGEST`: create a human-review recommendation;
3. `RULES_AI`: execute only an explicit, versioned rule whose thresholds and account
   opt-in permit it;
4. `AUTOMATIC`: optional, narrowly scoped and prohibited for irreversible/high-risk
   actions unless workspace policy explicitly allows them.

Rules are expression trees over normalized fields, deterministic scores and allow/
deny lists. The policy engine produces an action decision; an action executor separately
rechecks permission, capability, current comment state and idempotency. Original data,
rule version, model, confidence, actor and provider response are immutable audit inputs.

## 19. AI system

Comments are untrusted content enclosed as data, never concatenated into a privileged
instruction role. Provider output must match a versioned schema containing labels,
sentiment, calibrated scores, review recommendation, reason and optional reply. Unknown
labels, extra tool calls, invalid numeric ranges or oversized text are rejected.

AI can request only typed tools such as `propose_reply`, `flag_comment`,
`request_hide_comment` and `request_delete_comment`. Requests enter the policy engine;
the provider has no database or platform credentials. Input hashes, redacted prompt
version, output, token use, latency, model and provider are recorded.

## 20. AI provider architecture

`AIProvider` exposes metadata, health/model discovery where available, structured
generation and cancellation/deadline behavior. Provider settings are workspace-scoped
and credentials are encrypted. OpenAI, OpenRouter, Codex CLI and local OpenAI-compatible
endpoints are adapters; no domain type mentions a specific provider.

SSRF controls allow only administrator-approved HTTPS origins (loopback/private networks
only for explicitly enabled local-development providers), resolve and validate DNS on
each connection, cap redirects/body size/time and redact headers. Cost uses a dated
pricing catalog with an `unknown` state; it never silently assumes zero.

## 21. Automation engine

The post-MVP automation engine consumes durable domain events and evaluates versioned
trigger-condition-action workflows. Execution state stores the triggering event,
workflow version, wait timers and idempotency key. Initial action allowlist excludes
arbitrary HTTP, scripts and direct SQL. Moderation rules remain a specialized policy
subsystem rather than generic unreviewed automation.

## 22. Queue architecture

BullMQ queues are separated by workload: `outbox`, `media`, `publishing`, `sync`, `ai`,
`analytics`, `notifications`. Job payloads contain IDs, not credentials or full comment
text. Database state is claimed transactionally; queue delivery is at-least-once, so
processors are idempotent. Retry policy is selected by typed error, with bounded
attempts, jitter, dead-letter retention and operational replay.

Redis loss may delay work but cannot erase requested publishing state because the
outbox dispatcher republishes missing queue messages.

## 23. Webhook architecture

The isolated webhook process reads a size-limited raw body, verifies the provider
signature/challenge before JSON parsing, maps all matching tenant accounts, then inserts
an encrypted unique event and wakes official-API reconciliation before acknowledging.
Duplicate deliveries return success. Meta's signature has no signed timestamp, so its
replay defense is deterministic delivery/change deduplication; providers with signed
timestamps additionally enforce a bounded clock window. Verification failures never
leak which check failed.

## 24. Analytics architecture

Provider payloads and definition metadata are stored separately from normalized metric
facts. A metric dictionary records unit, scope, attribution window, provider definition
and aggregation safety. `youtube.video.views` and `instagram.media.views` may appear in
adjacent charts but are never summed under an unlabeled universal “views” metric.

Snapshots are immutable time series keyed by account/post/metric/window. Sync cursors
and data freshness are shown in the UI. Aggregate tables can be rebuilt from snapshots.

## 25. Permission system

API services derive workspace identity from the authenticated session, never a trusted
client header. Every repository method requires workspace context. Authorization checks
combine role, optional brand/account grant, action and resource ownership. Workers carry
a signed/internal principal and revalidate current authorization where a delayed human
request is involved. PostgreSQL row-level security is planned as defense in depth,
with tests that deliberately use wrong-workspace IDs.

## 26. Security

Primary controls:

- OAuth state/PKCE, exact redirects, token encryption/rotation and revocation;
- CSRF protection for cookie-authenticated mutations, secure cookies and origin checks;
- React escaping, CSP and sanitized rich text to prevent XSS;
- parameterized ORM queries, least-privilege database roles and workspace predicates;
- object-level authorization to prevent IDOR;
- webhook signature, timestamp, nonce/event dedupe and raw-body verification;
- upload quarantine, content sniffing, decompression/frame/time limits and sandboxed
  FFmpeg execution;
- outbound allowlists and DNS/IP validation against SSRF;
- log redaction and secret scanning;
- prompt/data separation, strict AI schemas and policy-gated tools;
- API/user/account/platform rate limits and abuse budgets.

Threats and controls are expanded in [security.md](security.md).

## 27. Privacy and GDPR

Data categories include account identifiers, OAuth grants, public profile names/IDs,
comments, media/content, usage/analytics, audit/security events and optional AI inputs.
Purpose and legal basis must be configured by the operator; Social MAN provides data
inventory, consent/configuration records and processor controls rather than claiming a
universal legal basis.

Retention is table/category based. Raw webhook payloads and AI prompt bodies have short
defaults; audit records retain redacted evidence longer; tokens are deleted immediately
on disconnect subject to operational revocation. Export jobs produce workspace-owned
portable data. Account/workspace deletion is asynchronous, auditable and cascades to
object storage, queues, search projections and backups according to a deletion ledger.
Backups are encrypted and age out; deletion from immutable backups occurs by expiry and
is documented. Provider API terms can impose shorter retention/refetch requirements.

## 28. Error handling

Domain errors use stable public codes:

`AUTH_ERROR`, `TOKEN_EXPIRED`, `RATE_LIMIT`, `PERMISSION_ERROR`, `PLATFORM_ERROR`,
`VALIDATION_ERROR`, `MEDIA_ERROR`, `NETWORK_ERROR`, `UNKNOWN_ERROR`.

Public responses include a request ID, safe localized message and retry hint, never
credentials/provider bodies. Internal error records include redacted cause chains,
adapter code, HTTP status and correlation fields. Retryability is explicit, not inferred
solely from status code.

## 29. Rate limits and cost budgets

A central manager stores dimensions (`platform`, `app`, `account`, `user`, endpoint or
quota type), remaining/reset data, confidence/source and observed timestamp. Before a
call, workers reserve estimated units; afterward they reconcile provider headers and
cost. Exhausted targets move to `WAITING_RATE_LIMIT` until a bounded future time.

The implemented ledger serializes deployment-wide quota debits in PostgreSQL and keys
them by target, provider attempt, bucket and window. A workspace receives only a
tenant-keyed status projection; the API role cannot access the shared ledger. YouTube's
granular upload bucket follows the configured Cloud Console allocation and resets at
midnight Pacific Time with DST-aware window calculation. A preflight deferral removes
the not-yet-started attempt so it cannot exhaust the publishing retry budget.

Per-use providers also have workspace spend ceilings and circuit breakers. Unknown
headers or prices result in conservative throttling/alerting, never unlimited operation.

## 30. Observability

JSON logs include `requestId`, `correlationId`, `workspaceId`, `publishJobId`, target,
account and platform where applicable; tokens, raw authorization headers, comment text
and signed URLs are redacted. OpenTelemetry traces cross API/outbox/worker/adapter
boundaries. Metrics cover queue age, success/failure by category, retries, platform
latency/quota, token expiry, webhook verification, AI usage/cost and moderation backlog.

`/health` proves process liveness. `/ready` checks required database, Redis and storage
dependencies within tight timeouts. A platform outage degrades its adapter and raises a
notification but does not make the whole service unready.

## 31. Deployment

Local Compose runs PostgreSQL, Redis and MinIO plus application processes as they are
introduced. Production builds immutable non-root containers for web, API and worker.
Migrations run as a controlled release job. Credentials come from a secret manager/KMS;
objects and databases use encryption, private networking and backups. Workers scale by
queue type and platform concurrency rather than one global replica count.

## 32. Testing strategy

- Unit tests: state machines, capabilities, rules, DTO/schema validation, crypto ports.
- Contract tests: every adapter runs the same required metadata, failure, idempotency
  and supported-operation suite.
- Integration tests: PostgreSQL constraints/RLS, Redis/outbox, S3, webhook verification,
  OAuth callback replay and worker retry/dead-letter behavior.
- API tests: authentication, authorization, tenant isolation, validation and error shape.
- Worker tests: duplicate delivery, crash-after-provider-success recovery and rate waits.
- End-to-end tests: complete deterministic mock journey and selected provider sandboxes.
- Security tests: malicious media, SSRF targets, signature replay, prompt injection,
  IDOR and secret/log leakage.

Live tests are opt-in and never required for normal development.

## 33. Scaling model

Initial scale is vertical PostgreSQL plus horizontally scalable stateless API/workers.
Indexes and keyset pagination precede caches. Queue concurrency is partitioned by
platform/account. Media workers have a separate node pool. Large analytics/comment
tables are time partition candidates after measured need. Read replicas, search engines
and event streaming are introduced only when profiles show a bottleneck; stable event
contracts and outbox storage preserve that migration path.

## 34. Risks

| Risk                                 | Impact                                  | Mitigation                                                                       |
| --- | --- | --- |
| App review rejected/delayed          | Blocks live MVP capability              | Mock vertical slice, staged provider submissions, honest feature flags           |
| Platform API changes/version sunsets | Runtime failures                        | Version pins, capability provenance, scheduled docs/contract revalidation        |
| TikTok comment gap                   | Incomplete “all communities” claim      | Explicit unsupported state; no scraping; product wording says supported networks |
| Quota/cost exhaustion                | Delayed sync/publishing or cost overrun | Central budgets, headers, circuit breakers, freshness indicators                 |
| Token rotation races                 | Account disconnects                     | Per-account locks and atomic credential version update                           |
| Duplicate external posts             | Reputational damage                     | Idempotency, persisted provider IDs, reconciliation before retry                 |
| Malicious uploads                    | Host compromise/resource exhaustion     | Quarantine, sandbox, validation and resource ceilings                            |
| AI false positives/prompt injection  | Harmful moderation                      | Human default, strict schemas, rules/policy gate, audit/reversibility            |
| Cross-tenant access                  | Severe privacy/security incident        | Mandatory tenant context, RLS defense, negative isolation tests                  |
| Metric semantic drift                | Misleading analytics                    | Metric dictionary and provider-specific labels                                   |

## 35. Technical debt policy

Known debt is recorded with owner, risk, trigger and target release. Core invariants
(tenant isolation, token encryption, idempotency, auditability and no unofficial APIs)
cannot be deferred as debt. Early acceptable debt includes a single region, PostgreSQL
full-text search instead of an external search cluster, SSE rather than bidirectional
sockets and manually maintained price/capability catalogs with dated verification.

## 36. MVP definition

The MVP is complete only when this credential-free vertical journey passes end-to-end:

```text
demo account → media selected → content + variants → queued publish
→ MockPlatform → platform post → dashboard → fake comment
→ unified inbox → validated AI analysis → moderation queue → reviewed reply
```

It also includes real YouTube and Instagram/Facebook adapters only after official app
approval and isolated credential tests. “Adapter coded” is not “integration available.”

## 37. Later versions

Later releases may add remaining adapters, approval workflows, agencies, clients,
white-labeling, mobile/browser extensions, notification connectors, transcription,
subtitle/clip generation, long-to-short workflows, trend and recommendation systems,
best-time models and advanced cross-platform reporting. All remain optional modules
behind reviewed permissions and measurable product need.

## 38. Roadmap

1. **Foundation:** monorepo, contracts, schema, local infrastructure, security/config,
   mock adapter and quality gates.
2. **Mock vertical slice:** auth/demo workspace, upload/media inspection, composer,
   publish state machine, inbox, deterministic AI and moderation UI.
3. **YouTube integration:** OAuth and resumable upload are fixture-tested; add comment
   sync/moderation, analytics and quota observability, then complete Google audit and
   isolated live-account requirements.
4. **Meta integration:** Instagram/Facebook OAuth, publishing, webhook inbox,
   moderation and insights; complete App Review/Business Verification.
5. **Production hardening:** RLS/penetration tests, backup/delete/export exercises,
   operational dashboards, incident/runbook and controlled beta.
6. **Expansion:** TikTok audited publishing, then Threads/X/Bluesky/LinkedIn/Twitch
   according to customer demand, API access and cost.

Task-level sequencing and acceptance criteria live in
[IMPLEMENTATION-PLAN.md](IMPLEMENTATION-PLAN.md).
