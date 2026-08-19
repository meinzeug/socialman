# Architecture

This document is the implementation view of the target architecture defined in
[SOCIAL-MAN-CONCEPT.md](SOCIAL-MAN-CONCEPT.md).

## Chosen shape

Social MAN is a TypeScript modular monolith in an npm-workspace monorepo, deployed as
four processes:

| Process | Responsibility | Must not do |
| --- | --- | --- |
| `web` | Next.js UI, server rendering, browser-safe client | hold provider secrets or run FFmpeg |
| `api` | REST, sessions/RBAC, OAuth callbacks, SSE | block on transcodes or long provider workflows |
| `webhook` | public provider callbacks, raw-body verification, inbox dedupe | access user sessions, OAuth tokens or publishing operations |
| `worker` | outbox, media, publishing, sync, AI, analytics | accept public traffic or infer user authorization |

The packages implement ports and domain logic. Applications assemble them. Concrete
platform, AI, queue and storage adapters depend inward on contracts; core packages do
not import concrete providers.

The current UI is a Next.js 16 App Router application. Its browser API boundary uses
credentialed CORS against the Fastify origin while session tokens remain in HttpOnly
cookies. Pages render loading, error and empty states and never embed demo records in
the client bundle; Demo Mode data comes through the same workspace APIs used by future
live accounts.
Every page request is dynamically rendered behind the Next.js 16 Proxy boundary so a
fresh CSP nonce can be applied to framework and page scripts. Production permits browser
connections only to the configured API and public media origins and does not enable
unsafe inline/eval script execution. ADR 0011 records the security/performance trade-off.

## Dependency rule

```text
apps ───────────────► application/domain packages
                          ▲
infrastructure adapters ──┘

platform-youtube ──► platform-core ──► shared
platform-meta ─────► platform-core ──► shared
platform-mock ─────► platform-core ──► shared
provider adapters ─► ai-core ────────► shared
api ───────────────► auth ───────────► shared
```

Cycles are prohibited. UI DTOs are not database rows. Provider payloads do not cross
the adapter boundary except into explicitly named raw evidence fields.

## Transaction and event boundaries

Commands mutate one aggregate and append an outbox event in one PostgreSQL transaction.
The outbox dispatcher publishes the event's ID to BullMQ. A worker loads the event and
current aggregate state, uses a claim/lease, performs an idempotent step and records the
result plus subsequent event transactionally. At-least-once queue delivery is expected.

Inbound provider events follow the inverse inbox pattern: the isolated ingress verifies
the raw request, fans out to matching tenant accounts, encrypts and inserts a
deduplicated `webhook_event`, schedules official-API reconciliation and acknowledges.
Provider API responses alone are never used as the only evidence that a publish occurred.

## Consistency model

- Workspace, membership, credential and publishing state require strong DB consistency.
- Dashboard and inbox counters are eventually consistent projections.
- Realtime messages are hints; clients reload authoritative projections after reconnect.
- Platform state is externally consistent only after reconciliation. An uncertain
  timeout remains `UNKNOWN`/`RECONCILING`, not immediately retryable.

## Multi-tenancy

All tenant-owned records include `workspace_id`. The API derives workspace access from
the authenticated session and passes a mandatory `WorkspaceContext`. Repository APIs
include the workspace predicate even when looking up a globally unique UUID. Composite
foreign keys prevent cross-workspace parent/child relations. PostgreSQL RLS is the
second barrier using a transaction-local workspace setting and a separate maintenance
role for controlled cross-tenant jobs.

## Realtime choice

Server-Sent Events are selected for the MVP. Social MAN initially needs server-to-client
status/inbox notifications, for which SSE is simpler through proxies, reconnects with
event IDs and works with normal HTTP authentication. Client mutations remain REST.
WebSockets become justified only for future bidirectional collaborative editing or live
chat at scale. This decision is recorded in ADR 0003.

The API now exposes a tenant-authorized durable outbox stream with `Last-Event-ID`,
heartbeats, cursor-reset signaling and a JSON polling fallback. The operations shell
holds one EventSource per active workspace; dashboard, content, inbox and moderation
reload their authoritative projections after debounced event hints.

## Availability boundaries

Database, Redis and object storage are required dependencies. Platform APIs and AI
providers are optional/degraded dependencies. `/ready` checks only required local
dependencies. Platform circuit breakers, rate states and token problems are reported in
account health and notifications, not global readiness.

Meta app, Page and business-use-case headers are dynamic pressure signals, not fixed
quotas. The adapter validates and retains them only by an in-memory access-token digest;
workers persist a separate workspace/account projection with a 100-percent ceiling and
without provider business IDs. A missing header remains unknown, and telemetry
persistence is best-effort so it can never trigger a duplicate provider mutation.

## Observability boundary

The reusable `observability` package owns bounded Prometheus formatting. The API adds
only registered route templates, method and status; it never adds tenant or resource
identifiers. The endpoint is absent by default and protected by a distinct bearer secret
when enabled. Correlation/causation IDs remain the trace propagation contract across
API, outbox, worker and adapters. See [observability.md](observability.md).

## Versioning

- REST begins under `/api/v1`; compatible fields are additive.
- Domain events have a stable name and positive integer `schemaVersion`.
- Adapter metadata includes adapter/API version and capability evidence date.
- AI prompts and output schemas have independent versions.
- LinkedIn/Meta and similar date/version headers are pinned inside their adapter.

## Repository target

```text
apps/
  api/
  web/
  worker/
packages/
  ai-core/
  auth/
  config/
  database/
  media/
  observability/
  platform-core/
  platform-meta/
  platform-mock/
  platform-youtube/
  queue/
  shared/
  ui/
docs/
  decisions/
docker/
```

Directories are introduced when a task owns executable behavior; empty placeholder
packages are avoided.

## Architecture invariants

1. No domain import of a concrete platform, AI, storage or queue implementation.
2. No token or provider secret in browser state, queue payloads, logs or errors.
3. No external mutation without workspace authorization, capability check, idempotency
   key and audit context.
4. No AI output directly reaches a platform adapter.
5. No aggregate publishing status discards target-specific outcomes.
6. No comment or webhook ingestion without a provider-scoped deduplication key.
7. No platform metric is normalized without its original definition and raw evidence.
8. No unsupported provider operation is emulated with unofficial access.
9. No workspace deletion cascades before provider credentials and referenced storage
   objects have passed the retry-safe cleanup phase.

## ADR index

- [ADR 0001 — TypeScript modular monorepo](decisions/0001-typescript-modular-monorepo.md)
- [ADR 0002 — PostgreSQL outbox with BullMQ](decisions/0002-postgresql-outbox-bullmq.md)
- [ADR 0003 — SSE for MVP realtime](decisions/0003-sse-realtime.md)
- [ADR 0004 — Capability descriptors](decisions/0004-capability-descriptors.md)
- [ADR 0005 — Server-side sessions and Argon2id](decisions/0005-server-side-sessions-argon2id.md)
- [ADR 0006 — YouTube comment polling](decisions/0006-youtube-comment-polling.md)
- [ADR 0007 — Isolated webhook ingress](decisions/0007-isolated-webhook-ingress.md)
- [ADR 0008 — Delayed workspace deletion](decisions/0008-delayed-workspace-deletion.md)
- [ADR 0009 — Multi-stage container images](decisions/0009-multi-stage-container-images.md)
- [ADR 0010 — Encrypted logical backup and deletion ledger](decisions/0010-encrypted-logical-backup-and-deletion-ledger.md)
- [ADR 0011 — Request-nonce CSP over static rendering](decisions/0011-request-nonce-csp-over-static-rendering.md)
