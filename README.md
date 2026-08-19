# Social MAN

Social MAN is a modular social-media operations platform built around four principles:

- **One input → many networks**
- **One inbox → all communities**
- **One AI layer → all accounts**
- **One dashboard → complete control**

The repository contains the architecture baseline, strict domain/provider contracts,
the tenant-aware PostgreSQL schema, hardened Fastify API and webhook ingress processes
with server-side authentication/RBAC, a durable publishing worker and the first Next.js
operations UI.
Platform differences are intentionally represented through capability-aware adapters;
Social MAN never simulates unavailable APIs through scraping.

## Current scope

The credential-free MVP vertical slice is implemented with MockPlatform. YouTube and
Meta (Instagram/Facebook) are implemented behind feature flags and fixture-tested
against their official APIs; enabling them for customers still requires provider
credentials, app review/audit and isolated live-account evidence. TikTok is prepared
architecturally, while its commercial comment-management limitations remain explicit.

Start with:

- [Software concept](docs/SOCIAL-MAN-CONCEPT.md)
- [Implementation plan](docs/IMPLEMENTATION-PLAN.md)
- [Platform capability matrix](docs/platform-capabilities.md)
- [Repository audit](docs/repository-audit.md)
- [Architecture](docs/architecture.md)
- [Privacy lifecycle](docs/privacy.md)
- [Operations and recovery](docs/operations.md)
- [Observability](docs/observability.md)

## Local foundation commands

```bash
cp .env.example .env
npm install
npm run build
npm run check
```

The complete credential-free stack starts with `docker compose up -d`: infrastructure,
migrations, idempotent demo seed, API, worker and web UI. On a host-only setup, apply the
committed migrations with `npm run db:migrate:deploy`, then create the fixture with
`npm run db:seed`. The local database bootstrap creates separate owner, API,
cross-workspace worker and narrowly granted webhook-ingress roles; application traffic
never uses the owner role. Demo login defaults are documented in `.env.example` and are
rejected in production mode.

The built operational processes can then be started in separate terminals:

```bash
node --env-file=.env apps/api/dist/server.js
node --env-file=.env apps/worker/dist/server.js
node --env-file=.env apps/webhook/dist/server.js
npm run dev --workspace @social-man/web
```

No real social-media credentials are required for the mock-based foundation.

Production recovery commands are `npm run backup:database`,
`npm run backup:deletion-receipts` and `npm run restore:drill`; their required settings,
immutable-storage model and guarded restore procedure are documented in
[Operations and Recovery](docs/operations.md). CI executes the complete PostgreSQL
integration and encrypted recovery drill and builds/scans every production image.

`npm run test:e2e:install` installs the isolated Chromium test runtime and
`npm run test:e2e` executes the credential-free Playwright journey. CI runs it against
the complete Compose stack, checks serious/critical WCAG findings and verifies that the
standalone production web image contains no prefilled demo credential.

## Status

This repository contains the complete credential-free vertical slice and the
controlled-beta application baseline. Login, dashboard projections,
account/capability views, content creation, target-level MockPlatform publishing,
Unified Inbox reads, persistent AI analysis, reply/moderation execution, secure direct
media upload, FFprobe inspection, versioned YouTube/Meta/Instagram FFmpeg delivery
outputs and resumable realtime workspace events are implemented. The publishing worker
waits for the destination-specific validated artifact. The web UI exposes those real
endpoints, updates live and supports
dark/light/system display modes. Calendar, definition-safe analytics, AI usage,
notifications, audit/system views and global Ctrl/Cmd-K search use tenant-isolated APIs.
The AI Control Center configures encrypted OpenAI Responses, OpenRouter and exact-
allowlisted compatible endpoints without returning keys. Dated model prices feed
atomic monthly cost reservations, hard budget enforcement and immutable usage history;
the deterministic provider remains available only in demo mode.
Brand Profiles are audited and feed immutable policy snapshots into queued AI work, so
later voice edits cannot silently alter an existing analysis. The Create and Content
views support editable account-specific titles, captions and platform fields plus
timezone-safe immediate or scheduled publishing.
Publishing and moderation requests are transport-idempotent. Inbox bulk analysis,
flag/ignore/hide/delete uses an expiring server preview, confirmation and a separate
result for every selected comment instead of hiding partial provider limitations.
Versioned moderation automations use a bounded rule tree, a deduplicated evaluation
ledger, current account capabilities and two separate automod opt-ins. The account
center now has a real server-side OAuth boundary with one-time hashed state, PKCE,
AES-256-GCM envelope encryption, scope/expiry display, reauthorization and revoking
disconnect. The YouTube authorization/token/channel-discovery provider is implemented
behind `ENABLE_YOUTUBE`; it is not offered without configured Google credentials.
The worker refreshes expiring OAuth credentials through skip-locked leases, preserves
non-rotated refresh tokens, applies bounded backoff and raises an audited reauthorization
notification on terminal grants. A separately throttled scan warns once per concrete
access/refresh-token expiry before that terminal state. YouTube resumable video
publishing is fixture-tested:
its provider session is encrypted before media transfer, interrupted uploads resume from
the provider-confirmed offset, and public/unlisted visibility stays locked behind the
post-audit release flag. A deployment-wide PostgreSQL quota ledger now reserves the
current granular `videos.insert` budget atomically, defers targets without consuming a
publish attempt and exposes workspace-safe quota snapshots in the System UI. YouTube
comment reads, replies and moderation now use the official Data API behind leased,
cursor-safe polling with incremental high-water scans, daily full reconciliation,
source-separated review flags and the same atomic quota ledger. YouTube Analytics uses
validated daily channel and owned-video/Short reports with definition-versioned raw
observations, safe aggregation metadata, leased refresh and a configurable local request
ceiling. YouTube custom
thumbnails are retry-safe and fixture-tested. YouTube live-account validation plus Meta
App Review/live-account validation remain release gates. Meta Page/Instagram account
discovery plus Facebook text/image/video/Reel and Instagram JPEG/Reel/video-Story
publishing are fixture-tested. Meta comment/reply fallback polling, explicit moderation
mutations and signed webhook ingestion are also fixture-tested. Webhook bodies are
encrypted at rest
and duplicate deliveries wake tenant-safe official-API reconciliation only once.
Definition-safe Instagram account and owned-Reel Insights are fixture- and
PostgreSQL-integration-tested. Account observations and Reel lifetime observations use
separate scopes and subject keys. Facebook Page Insights imports the conservative v26
daily `page_media_view` and `page_post_engagements` set, explicitly rejects deprecated
impressions and remains live-release-gated by approved-account evidence. Facebook Reel
upload hosts are allowlisted before credentials are sent, and upload phases use encrypted
restart checkpoints to prevent duplicate public posts.
Validated app, Page and business-use-case usage pressure is projected per
workspace/account without persisting access tokens or provider business IDs.
The Settings area now exposes bounded retention policies, portable secret-free exports
and an OWNER-only delayed Workspace deletion. Scheduling deletion freezes writes,
revokes provider credentials, removes storage objects and finally cascades tenant data;
only a hashed non-tenant receipt and expiring backups remain. Encrypted backup,
isolated restore and restoration-time re-deletion drills are automated; managed immutable
backup expiry remains a deployment release gate. A passing
mock or HTTP fixture does **not** imply that a real
platform integration has been approved or
credential-tested. Live integration status and prerequisites are tracked in
`docs/platform-capabilities.md`.
