# Social MAN — Implementation Plan

Status: 2026-08-19
Execution rule: every task is merged only with implementation, relevant tests,
successful typecheck/lint and updated documentation. Live-provider completion requires
approved credentials and recorded contract-test evidence; mock success is not evidence
of provider approval.

## Execution status

- Completed and verified locally: Tasks 1.1, 1.3, 1.4, 1.6 and the Task 2.1 API shell.
- Implemented with source-level verification: the Task 1.5 initial schema/migrations,
  composite tenant keys and fail-closed RLS policies.
- Implemented foundation: Task 4.1 outbox claims, stable ID-only BullMQ jobs, bounded
  failures/dead-letter state, lease recovery and graceful worker shutdown.
- Implemented and unit/API-tested: Task 2.2 Argon2id login, opaque server-side sessions,
  CSRF origin checks, append-only auth events and deny-by-default workspace RBAC.
- Implemented and tested against disposable PostgreSQL: production-blocked, idempotent
  demo seed with 3 brands, 6 Mock accounts, 20 posts, 200 comments, analytics and a
  human-review moderation queue; real login/session/logout and negative RLS checks pass.
- Implemented and browser-tested: Next.js operations shell, login, dashboard, content
  composer/library, account capability center, Unified Inbox, moderation queue and
  dark/light/system themes. The UI consumes authenticated APIs rather than static data.
- Implemented: Playwright vertical journey and narrow-viewport suite, WCAG 2.1 A/AA
  automated checks on login/dashboard, production-image demo-credential exclusion and
  Compose-backed E2E execution in CI. Automated scanning found and closed initial
  light-theme contrast defects.
- Implemented and rendered-output-tested: per-request strict CSP nonce on every dynamic
  Next.js page, explicit API/media egress origins and production exclusion of unsafe
  inline/eval scripts. ADR 0011 records the dynamic-rendering trade-off.
- Implemented and disposable-PostgreSQL-tested: workspace dashboard/account/brand/content
  endpoints, transactional content/outbox writes, optimistic content edits, publishing
  request creation, target capability checks, durable worker leases/retries, MockPlatform
  publication, comment filters/search and audited human moderation decisions.
- Implemented and disposable-PostgreSQL-tested: deterministic schema-validated AI
  analysis, policy-gated reply proposals, approved reply/hide/delete execution,
  direct S3 upload sessions, quarantine, SHA-256/magic-byte/FFprobe inspection,
  versioned YouTube/Meta/Instagram FFmpeg outputs and destination-specific short-lived
  media handoff to publishing. The Composer exposes this complete flow.
- Docker/CI definitions now validate Compose, build every production target, scan source
  and images and exercise PostgreSQL integration/recovery. Execution evidence for the
  target PostgreSQL 17, Redis and MinIO containers remains a required remote CI gate
  because Docker is unavailable on the implementation host.
- Realtime workspace delivery is implemented and PostgreSQL/browser tested with SSE,
  resume cursors, heartbeat, bounded backpressure and polling fallback. Dashboard,
  content, inbox and moderation refresh from event hints.
- Implemented and PostgreSQL/browser tested: month/week/list content calendar,
  definition-preserving cross-platform analytics, AI usage/cost ledger, notification
  center with audited reads, global search and queue/media/rate-limit system view.
- Implemented and PostgreSQL/browser tested: bounded deterministic moderation-rule
  engine, versioned/scoped rule API and UI, deduplicated evaluation ledger, capability
  checks and dual opt-in automatic-action gate. Global automod remains off by default.
- Implemented and unit/API/PostgreSQL/browser tested: one-time OAuth state, PKCE,
  account-bound AES-256-GCM envelope encryption, callback replay prevention,
  reauthorization/disconnect, token/scope status UI and a feature-gated YouTube OAuth
  provider with code exchange and channel discovery. No real Google credential was
  available for live validation.
- Implemented and unit/PostgreSQL-tested: cross-workspace skip-locked OAuth refresh
  leases, encrypted atomic rotation, preservation of stable refresh tokens, bounded
  retry/backoff and audited `REAUTHORIZATION_REQUIRED` notifications.
- Implemented and API/worker/PostgreSQL/browser tested: configurable retention,
  secret-free portable workspace exports, short-lived downloads, a seven-day
  owner-confirmed deletion freeze, provider credential revocation, storage cleanup,
  relational cascade and non-tenant hashed deletion receipts. An authenticated encrypted
  backup plus isolated restore/re-deletion drill passes against real PostgreSQL;
  immutable object-storage expiry remains deployment evidence.
- Implemented: pinned multi-stage API/worker/webhook/web/database images, full local
  Compose dependency startup, unprivileged read-only runtime containers and a
  least-privilege worker heartbeat exposed as non-critical readiness. Container-engine
  execution remains a CI/host gate because Docker is unavailable on this machine.
- Implemented and API/worker/PostgreSQL/browser tested: encrypted OpenAI Responses,
  OpenRouter structured-output and allowlisted OpenAI-compatible provider configuration,
  exactly-one-active-provider switching, versioned model pricing, atomic hard monthly
  budget reservations and the AI Control Center UI. Live provider calls remain gated by
  operator credentials, privacy setup and an isolated contract run.
- Implemented and API/PostgreSQL/browser tested: audited Brand Profile CRUD, immutable
  AI input/voice snapshots, editable account-specific content variants and timezone-safe
  immediate/scheduled publishing controls in the Content and Create views.
- Implemented and API/PostgreSQL/browser tested: proactive credential-expiry operations,
  HTTP-level publishing/moderation idempotency and preview-confirmed, per-item Bulk Inbox
  actions with partial-outcome reporting.
- Implemented and real-PostgreSQL-tested: AES-256-GCM portable dumps, integrity manifests,
  separately encrypted deletion-receipt export, guarded transactional restore and
  post-backup erasure replay. CI, recovery, release and incident runbooks are committed.
  Live OAuth remains gated by provider credentials, exact redirect registration and
  review access.

## Release gates

- **G0 Foundation:** reproducible workspace, contracts, schema and local dependencies.
- **G1 Demo vertical slice:** complete credential-free journey through publishing,
  comments, AI and moderation.
- **G2 External MVP:** YouTube and Meta pass provider test-account validation and
  production security review.
- **G3 Controlled beta:** operations, privacy exercises, backups and incident runbooks
  have been tested.

## EPIC 1 — Foundation

### TASK 1.1 — Monorepo and quality baseline

- **Goal:** establish a strict, reproducible Node.js/TypeScript workspace.
- **Files:** root `package.json`, lockfile, `tsconfig.base.json`, ESLint config,
  `.editorconfig`, `.gitignore`, workspace package manifests.
- **Dependencies:** repository audit and ADR 0001.
- **Implementation:** npm workspaces; Node 22 baseline; TypeScript strictness including
  unchecked-index and exact-optional checks; ESLint; Vitest; shared build conventions.
- **Acceptance:** one `npm run check` runs formatting verification, lint, typecheck and
  tests for every implemented workspace; no generated or secret material is tracked.
- **Tests:** sample unit suites execute under the root test command; deliberately invalid
  types fail a local compiler check during development.

### TASK 1.2 — Local infrastructure and validated configuration

- **Goal:** run PostgreSQL, Redis and S3-compatible storage locally without real
  provider credentials.
- **Files:** `compose.yaml`, `.env.example`, `packages/config/**`, `docs/deployment.md`.
- **Dependencies:** Task 1.1.
- **Implementation:** health-checked pinned images; non-production demo defaults;
  Zod-validated server/client configuration split; no permissive production fallbacks.
- **Acceptance:** `docker compose config` validates where Docker is installed; missing
  required production values fail startup with field names but no secret values.
- **Tests:** configuration happy path, invalid URL/range, production secret minimum and
  client-secret leakage tests.

### TASK 1.3 — Shared domain and event contracts

- **Goal:** create stable IDs, time/correlation context, error taxonomy and event
  envelopes used by all processes.
- **Files:** `packages/shared/src/**`.
- **Dependencies:** Task 1.1.
- **Implementation:** branded identifiers, serializable error DTOs, event name registry,
  schema version, causation/correlation IDs and UTC timestamp rules.
- **Acceptance:** no domain package depends on an app; events validate at boundaries;
  public errors cannot include arbitrary provider payloads.
- **Tests:** schema/version validation, exhaustive error mapping and serialization.

### TASK 1.4 — Platform and AI provider contracts

- **Goal:** make provider differences explicit before any real integration.
- **Files:** `packages/platform-core/**`, `packages/ai-core/**`,
  `docs/platform-adapters.md`, `docs/ai-system.md`.
- **Dependencies:** Tasks 1.1 and 1.3; capability research.
- **Implementation:** grouped optional platform operations, structured capability
  descriptors, typed errors, account/call context, publishing/comment/moderation DTOs;
  structured AI generation, versioned prompt/output schema and tool requests.
- **Acceptance:** unsupported methods cannot be called through a reported capability;
  AI output has no executable function reference or database/platform client.
- **Tests:** capability invariants, output-schema rejection, cancellation/deadline and
  adapter/provider contract harnesses.

### TASK 1.5 — Relational schema and tenant invariants

- **Goal:** encode the minimum complete domain schema and isolation constraints.
- **Files:** `packages/database/prisma/schema.prisma`, migrations, database package,
  `docs/database.md`.
- **Dependencies:** Tasks 1.1 and 1.3.
- **Implementation:** PostgreSQL/Prisma models, composite tenant foreign keys and unique
  constraints, indexes, enums, outbox/inbox, credential ciphertext fields, RLS migration.
- **Acceptance:** all tenant roots contain workspace ID; provider IDs are scoped;
  publishing target/idempotency and webhook/comment duplicates are constrained.
- **Tests:** migration from empty DB, relation/uniqueness checks and cross-workspace
  negative integration tests.

### TASK 1.6 — Mock platform adapter and contract suite

- **Goal:** create a deterministic, intentionally labelled adapter for demo and tests.
- **Files:** `packages/platform-mock/**`, shared contract-test utilities.
- **Dependencies:** Task 1.4.
- **Implementation:** in-memory account/posts/comments, configurable capabilities,
  deterministic fault/rate-limit injection, idempotent publishing and moderation.
- **Acceptance:** repeated idempotency key returns one platform post; unsupported actions
  fail explicitly; seeded comments support the full target journey.
- **Tests:** generic adapter contract plus state, failure, duplicate and capability tests.

## EPIC 2 — Identity, tenancy and API shell

### TASK 2.1 — API, health and observability shell

**Status:** Hardened Fastify shell, redacted structured logs, request/correlation IDs,
critical/non-critical readiness, graceful shutdown and an opt-in authenticated
Prometheus endpoint are implemented and tested. Metrics expose bounded registered-route
labels only; production collector routing and alert delivery remain deployment wiring.

- **Goal:** expose a hardened Fastify API process with operational endpoints.
- **Files:** `apps/api/**`, `packages/observability/**`.
- **Dependencies:** Epic 1.
- **Implementation:** request IDs, structured redacted logs, Helmet/CORS/body limits,
  `/health`, dependency-aware `/ready`, graceful shutdown and error mapper.
- **Acceptance:** platform outages do not fail readiness; dependency failures do;
  responses never contain stack traces/secrets.
- **Tests:** inject-based API tests, readiness fakes, redaction and shutdown tests.

### TASK 2.2 — Authentication, sessions and workspace authorization

- **Goal:** create secure application identity and workspace RBAC.
- **Files:** API auth/membership modules, web login route, DB migration.
- **Dependencies:** Tasks 1.5 and 2.1.
- **Implementation:** Argon2id or approved external identity strategy, rotating secure
  sessions, CSRF/origin validation, roles and optional brand/account grants.
- **Acceptance:** tenant context comes from session; all protected routes authorize
  resource and action; session invalidation is auditable.
- **Tests:** role matrix, CSRF, session fixation/rotation and IDOR/cross-tenant tests.

### TASK 2.3 — OAuth account lifecycle and credential vault

**Status:** Connection, encrypted persistence, replay-safe callback, reauthorization,
provider revocation, local credential destruction and leased token refresh/rotation are
implemented. Hourly, deduplicated refresh/access-token expiry scans create audited
notifications before a terminal refresh failure; successful reauthorization or
disconnect resolves obsolete warnings.

- **Goal:** safely connect, refresh, inspect and disconnect many accounts per platform.
- **Files:** account/OAuth modules, encryption port, account routes/UI.
- **Dependencies:** Tasks 1.4, 1.5 and 2.2.
- **Implementation:** hashed state, PKCE, callback consume, envelope encryption, atomic
  rotation locks, scope/capability snapshots, revocation and expiry notifications.
- **Acceptance:** tokens never reach logs/browser/plain DB; replayed callbacks fail;
  duplicate platform accounts are policy-controlled rather than schema assumptions.
- **Tests:** OAuth fake-server integration, replay, rotation race, encryption key version
  and disconnect cleanup tests.

## EPIC 3 — Media and content

### TASK 3.1 — Storage and secure upload

**Status:** Implemented and unit/PostgreSQL tested. Private server I/O and public signed
URL origins are separated so browsers never receive an internal Compose hostname. The
CI video journey covers MinIO upload, quarantine, FFprobe/FFmpeg processing and publish;
its target-container execution remains a required Docker-host gate.

- **Goal:** persist immutable, quarantined source media through a replaceable storage port.
- **Files:** `packages/media/**`, API media module, worker media queue.
- **Dependencies:** Tasks 1.2, 1.5 and 2.2.
- **Implementation:** presigned upload sessions, size/type/hash validation, quarantine,
  ownership checks and promotion lifecycle.
- **Acceptance:** API requests do not proxy large files; object keys are generated
  server-side; incomplete/mismatched uploads cannot become ready.
- **Tests:** MinIO integration, cross-tenant key access, expiry, spoofed MIME and hash mismatch.

### TASK 3.2 — FFprobe/FFmpeg processing

**Status:** Original inspection plus versioned YouTube/Meta video and Instagram JPEG
outputs are implemented and real-FFmpeg tested. The worker applies subprocess, thread,
time and output bounds and validates every result. Container-level resource/egress
isolation remains a deployment release check.

- **Goal:** inspect assets and generate validated platform variants asynchronously.
- **Files:** media worker, probe/plan/transcode modules.
- **Dependencies:** Task 3.1 and platform media constraint contracts.
- **Implementation:** subprocess argument arrays, no shell interpolation, time/resource
  limits, network-disabled sandbox, progress/events and post-output validation.
- **Acceptance:** HTTP remains non-blocking; failed media receives typed error; original
  is immutable and each output has provenance/hash.
- **Tests:** fixture matrix, malicious/truncated input, timeout, cancellation and golden probe data.

### TASK 3.3 — Content composer domain and UI

**Status:** Implemented for master content, account selection, capability gating, a
ready inspected source asset, editable per-account variants and timezone-aware immediate
or scheduled publication. Full provider-rendered visual previews remain incremental.

- **Goal:** author master content and editable variants for selected accounts.
- **Files:** content API/application module, `apps/web` create/content routes, UI package.
- **Dependencies:** Tasks 2.2 and 3.1.
- **Implementation:** drafts, optimistic versioning, per-account variants, platform
  validation and previews, brand defaults and timezone-aware schedule input.
- **Acceptance:** concurrent edits cannot silently overwrite; unsupported types/accounts
  are disabled with reason; AI-generated text remains editable.
- **Tests:** domain validation, stale update, account capability and browser form tests.

## EPIC 4 — Reliable publishing

### TASK 4.1 — Outbox and BullMQ infrastructure

- **Goal:** reliably bridge committed business intents to asynchronous workers.
- **Files:** `packages/queue/**`, DB outbox migration, worker shell.
- **Dependencies:** Tasks 1.2, 1.3 and 1.5.
- **Implementation:** transactional outbox claims, stable job IDs, heartbeat/reclaim,
  typed retry schedules, dead-letter metadata and graceful worker shutdown.
- **Acceptance:** DB commit without queue publish is recovered; duplicate job delivery is
  harmless; payload contains IDs, not secrets/content bodies.
- **Tests:** Redis/Postgres integration, dispatcher crash windows, reclaim and DLQ tests.

### TASK 4.2 — Publishing state machine and Mock execution

**Status:** Implemented for immediate/scheduled due-time Mock execution, bounded retry,
stable cross-restart idempotency, target attempts, partial aggregate status and media
signing. Live-provider reconciliation remains adapter-specific work.

- **Goal:** complete target-level immediate and scheduled publishing with MockPlatform.
- **Files:** publishing domain/API/worker, dashboard projections.
- **Dependencies:** Tasks 1.6, 3.3 and 4.1.
- **Implementation:** job/target/attempt transitions, UTC scheduler, capability recheck,
  idempotency, reconciliation on uncertain timeout and partial aggregate status.
- **Acceptance:** one target may publish while another retries/fails; retry never creates
  a second mock post; cancellation cannot erase published outcomes.
- **Tests:** transition property tests, clock-controlled schedules, crash-after-success,
  rate-limit wait, partial result and manual retry.

### TASK 4.3 — Realtime publishing UI

**Status:** Implemented and API/PostgreSQL/browser tested. Multi-instance high-volume
fan-out remains an operational scale trigger; cursor recovery is already durable.

- **Goal:** show target progress and errors without reload.
- **Files:** API SSE module and web dashboard/content views.
- **Dependencies:** Task 4.2.
- **Implementation:** authenticated workspace SSE, resumable event IDs, heartbeat and
  polling fallback; projections loaded before subscribing to avoid gaps.
- **Acceptance:** reconnect resumes or safely refreshes; one workspace cannot observe
  another's events; backpressure disconnect is graceful.
- **Tests:** SSE authorization, event ordering/reconnect and browser status tests.

## EPIC 5 — Inbox and moderation vertical slice

### TASK 5.1 — Comment ingestion, search and sync framework

- **Goal:** ingest mock/webhook/polled interactions into a durable unified model.
- **Files:** comments domain/API/worker, webhook inbox, sync cursor, inbox UI.
- **Dependencies:** Tasks 1.5, 1.6, 2.2 and 4.1.
- **Implementation:** raw-event verify/store/queue pipeline, idempotent comment versions,
  cursor polling, PostgreSQL full-text search and keyset pagination.
- **Acceptance:** duplicates produce one comment; edits/deletes update state; filters and
  search remain workspace-isolated; unsupported platforms expose freshness reason.
- **Tests:** webhook replay/signature fixtures, cursor crash boundary, search/filter and
  duplicate comment tests.

### TASK 5.2 — Deterministic AI and analysis pipeline

**Status:** Implemented for deterministic, OpenAI Responses, OpenRouter and allowlisted
OpenAI-compatible endpoints. API keys are encrypted, structured outputs are independently
validated and priced calls use versioned atomic monthly reservations. Real-provider
credentials and contract evidence remain deployment release gates.

- **Goal:** analyze comments through the provider contract with cost/provenance records.
- **Files:** deterministic provider, AI worker/API, analysis schema/UI.
- **Dependencies:** Tasks 1.4, 4.1 and 5.1.
- **Implementation:** versioned prompt assembly, untrusted data delimiting, strict output
  validation, token/cost ledger, timeout/retry and deduplicated input hashes.
- **Acceptance:** comment prompt injection cannot invoke tools; invalid provider output
  is stored as a failed analysis, never action; same version/input can be reused safely.
- **Tests:** adversarial text corpus, schema fuzzing, timeout, duplicate and cost tests.

### TASK 5.3 — Rules, policy engine and moderation queue

- **Goal:** implement Assist/Suggest/Rules+AI/Automatic modes with human defaults.
- **Files:** moderation domain/API/UI/worker and audit module.
- **Dependencies:** Tasks 5.1 and 5.2.
- **Implementation:** expression rules, allowlist overrides, decision records, human
  approval, capability-aware actions, reversible metadata and idempotent executor.
- **Acceptance:** AI never calls adapters directly; unsupported/unauthorized actions are
  absent and rejected server-side; automatic action records rule/model/confidence.
- **Tests:** rule truth tables, policy matrix, permission/capability race, duplicate action,
  undo where supported and immutable audit evidence.

### TASK 5.4 — Reply assistant and vertical E2E

**Status:** The credential-free browser journey covers login, global command palette,
text content creation, Mock target publishing through `PUBLISHED`, Unified Inbox reply
confirmation, serious/critical WCAG checks and responsive operations pages. CI runs it
against the complete PostgreSQL/Redis/MinIO/API/worker/web Compose stack.

- **Goal:** complete the required demo journey through an edited and published reply.
- **Files:** brand profile/reply modules, moderation/inbox UI and E2E fixtures.
- **Dependencies:** Task 5.3.
- **Implementation:** tone/brand prompt inputs, proposal/regeneration, user edit,
  confirmation, mock reply and realtime projection.
- **Acceptance:** seeded user can complete the full MVP flow without credentials; every
  external-looking action is visibly Mock; audit chain links input, proposal and actor.
- **Tests:** Playwright journey plus API/worker integration and accessibility checks.

## EPIC 6 — Live YouTube integration

### TASK 6.1 — YouTube OAuth, publishing and quota management

**Status:** OAuth authorization URL, PKCE exchange, leased refresh/revoke operations,
authenticated channel discovery and resumable publishing are fixture/PostgreSQL-tested.
The upload session is encrypted before transfer, retries reconcile the provider byte
offset, and unaudited projects are forced to private visibility. Custom thumbnail
assignment is fixture-tested with an inspected per-variant asset and a post-video
checkpoint that prevents duplicate upload. Live approved-account validation remains
open. Deployment-wide `videos.insert` and thumbnail quota is atomically reserved with
per-attempt idempotency, Pacific-time reset windows and workspace-safe status
projections.

- **Goal:** publish normal/Short-eligible video through the official Data API.
- **Files:** `packages/platform-youtube/**`, provider test configuration and docs.
- **Dependencies:** G1, Task 2.3 and approved Google project.
- **Implementation:** resumable upload, status reconciliation, thumbnail where allowed,
  quota buckets and private-until-audit handling.
- **Acceptance:** contract suite passes on an isolated channel; UI never promises public
  publishing before audit; quota/processing status is visible.
- **Tests:** recorded HTTP fixtures, resumable interruption and opt-in live test.

### TASK 6.2 — YouTube comments and analytics

**Status:** Comment read/reply/delete/moderation is fixture- and PostgreSQL-tested.
Cursor leases traverse thread and reply pages across YouTube moderation states,
incremental scans use a high-water mark, and a daily configurable full pass reconciles
late replies. Provider/AI/rule/manual review causes remain independent. General Data API
quota is reserved for sync and moderation without consuming attempts while deferred.
Daily account and owned-video/Short reports now persist definition-versioned `views`,
engaged views, interactions, watch-time and average-duration/percentage; channel reports
also include subscriber changes. Additive and non-additive metrics remain distinct,
report rows are bounded/schema-validated, post queries use an explicit video filter and
freshness is visible. Live approved-channel validation is still open.

- **Goal:** sync/reply/moderate comments and fetch correctly labelled metrics.
- **Files:** YouTube comment/analytics operations and sync jobs.
- **Dependencies:** Task 6.1.
- **Implementation:** comment thread pagination, reply and moderation states, polling
  because video push lacks comments, Analytics reports and retention refresh.
- **Acceptance:** reject/hold/publish terminology remains accurate; quota cost is
  reserved; stale API data is refreshed/deleted per policy.
- **Tests:** pagination/edit/delete fixtures, quota exhaustion and live sandbox cases.

## EPIC 7 — Live Meta integration

### TASK 7.1 — Instagram/Facebook OAuth and account discovery

**Status:** Facebook Login for Business is implemented behind `ENABLE_META` for
separate Facebook Page and Instagram Professional connection intents. Authorization-code
and long-lived-token exchange, effective permission discovery, up to 100 managed Pages,
linked professional identities, per-Page token envelopes and Page-task capability gates
are fixture-tested against pinned Graph API v26.0. App Review/Advanced Access, Business
Verification, real account evidence and expiry/reauthorization exercises remain open.

- **Goal:** connect eligible professional Instagram accounts and Facebook Pages.
- **Files:** `packages/platform-meta/**`, OAuth/account UI, review evidence docs.
- **Dependencies:** G1, Task 2.3, Meta app and business verification.
- **Implementation:** supported login flow(s), Page/IG identity discovery, long-lived
  token handling, Page tasks, granted permissions and effective capabilities.
- **Acceptance:** personal/unsupported accounts are rejected with official reason;
  token/scopes never leak; reauthorization path works.
- **Tests:** fixture-based token/discovery and opt-in provider test accounts.

### TASK 7.2 — Meta publishing, webhooks, moderation and insights

**Status:** The v26.0 adapter now publishes Facebook Page text/image/video/Reel posts and
Instagram Professional JPEG/Reel/video-Story content. Instagram container state is
checkpointed and polled; Facebook mutations and Instagram `media_publish` are
checkpointed before their non-idempotent request and never blindly repeated after an
ambiguous outcome. Meta receives one-hour signed pull URLs without storage credentials.
Facebook Reel start/transfer/finish uses encrypted resumable checkpoints and an exact
`rupload.facebook.com` destination allowlist. Definition-versioned Facebook Page daily
`page_media_view` and `page_post_engagements` reports are fixture-tested against the
pinned v26 request/response contract; deprecated impressions are rejected and live
reviewed-account validation remains open. Definition-versioned Instagram daily account
`views`, `reach`, `profile_views` and owned-Reel lifetime `shares`/`comments` reports are
fixture-tested; post persistence is PostgreSQL-integration-tested, empty data is not
converted to zero and reach is non-additive. Valid `X-App-Usage`, `X-Page-Usage` and
`X-Business-Use-Case-Usage` percentages are projected tenant-safely without provider
business IDs, while malformed/absent headers remain unknown.
Facebook/Instagram post→comment→reply cursor polling plus
reply/hide/unhide/delete mutations are fixture-tested and wired to the existing leased
sync/moderation workers. The isolated Meta webhook ingress now verifies raw-body HMAC,
fans out tenant-safely, stores encrypted/deduplicated evidence and wakes full official-API
comment reconciliation.

- **Goal:** deliver official image/video/Reel publishing and unified comments.
- **Files:** Meta operation modules, webhook fixtures, analytics mapping.
- **Dependencies:** Task 7.1 and required Advanced Access.
- **Implementation:** media containers/status, rolling publish limit, Page/Reel flows,
  signed webhook ingestion, reply/hide/delete, insights definitions.
- **Acceptance:** provider-specific constraints are validated before enqueue; webhook
  replay is harmless; empty insight data is not rendered as zero.
- **Tests:** official payload fixtures, signature/replay, container timeout, partial
  permissions and opt-in live test.

## EPIC 8 — Production hardening

### TASK 8.1 — Privacy lifecycle and retention

**Status:** Application lifecycle is implemented. Retention policies, portable exports,
workspace freeze/cancellation, official credential revocation, object cleanup,
transactional cascade and minimal hashed receipts are unit/API tested. Restricted API
and worker role queries run against disposable PostgreSQL, and the Settings workflow is
browser-tested. Encrypted backup/restore and restoration-time re-deletion pass against
real PostgreSQL. Managed immutable-backup expiry and large-workspace scratch-volume
tests remain production-environment gates.

- **Goal:** make inventory, export, retention and deletion operational.
- **Files:** privacy service/jobs/UI, retention policy tables, runbooks.
- **Dependencies:** G2.
- **Implementation:** data inventory, export archive, deletion ledger across DB/storage/
  search/queues, backup expiry evidence and provider-specific retention rules.
- **Acceptance:** a test workspace export is complete and its deletion leaves only
  legally/configurably retained redacted audit evidence.
- **Tests:** export manifest, deletion race/retry, object cleanup and backup simulation.

### TASK 8.2 — Operations, security review and controlled beta

**Status:** Encrypted logical backup, external deletion-ledger export, guarded restore,
real database recovery/re-deletion verification, pinned CI, dependency/source/container
scans, authenticated Prometheus process/HTTP metrics and recovery/release/provider/key/
DLQ/privacy incident runbooks are implemented. CodeQL analysis and per-image CycloneDX
SBOM artifacts are required CI gates with immutable action pins. Official opt-in Node.js
OpenTelemetry auto-instrumentation exports bounded server traces through standard OTLP;
metrics and application logs retain their separate controlled paths.
Target-container CI, load/chaos/DAST, live-provider exercises, managed-KMS custody,
alert delivery and independent manual penetration review remain release-environment
gates rather than locally fabricated evidence.

- **Goal:** prove the service can be operated safely.
- **Files:** deployment/monitoring/security configs, dashboards, alerts and runbooks.
- **Dependencies:** Tasks 8.1 and all MVP live adapters.
- **Implementation:** OpenTelemetry, SLOs, queue/platform/credential alerts, encrypted
  backups/restore, secret rotation, dependency/container scans and incident exercises.
- **Acceptance:** restore, key rotation, provider outage, DLQ replay and account
  compromise drills pass; high severity security findings are closed.
- **Tests:** load/soak, chaos/failure injection, restore drill, DAST and manual review.

## Deferred adapter sequence

After G3, integrate one provider per epic using the same pattern: capability matrix
revalidation → access/approval → adapter implementation → generic contract suite →
provider fixtures → opt-in isolated live tests → UI enablement. Recommended order is
TikTok publishing, Threads, Bluesky, LinkedIn, X and Twitch live chat, but customer need,
official access and cost may reorder it.

## Current execution point

The credential-free vertical slice now includes Tasks **1.1–1.6**, **2.1–2.2**,
**3.1–3.2**, the core of **3.3**, **4.1–4.3**, and the
analysis/human-execution core of **5.2–5.4**. Operational calendar, analytics, AI usage,
notifications, audit, search and system projections are also live. Database recovery
drills and CI/incident controls are implemented. Remaining external critical path:
provider-approved YouTube/Meta live validation, production KMS/observability wiring and
independent security/operations exercises.
