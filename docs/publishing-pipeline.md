# Publishing Pipeline

## Aggregate and target state

A request creates one `publishing_job` and one `publishing_target` for every selected
social account. The job is a summary; target rows are authoritative.

```text
DRAFT → QUEUED → PROCESSING → UPLOADING ─────► PUBLISHED
                  │             │
                  ├► WAITING_RATE_LIMIT ─► QUEUED
                  ├► RECONCILING ─────────► PUBLISHED / RETRYING / FAILED
                  └► RETRYING ────────────► QUEUED / FAILED

DRAFT / QUEUED / WAITING_RATE_LIMIT / RETRYING ─► CANCELLED
```

Transitions are validated with a `state_version` compare-and-swap. `PUBLISHED` is
terminal. Cancel does not delete prior attempts or a discovered provider post.

Aggregate status is derived:

- all published → `PUBLISHED`;
- at least one published plus a terminal non-published target →
  `PARTIALLY_PUBLISHED`;
- no published targets and all terminal failures → `FAILED`;
- otherwise the most operationally relevant active state.

## Request path

1. The API authenticates, authorizes and validates content/target ownership.
2. It snapshots effective capabilities and media/variant versions.
3. It creates the job, targets and `publish.requested` outbox event transactionally.
4. The dispatcher emits only event/target IDs to BullMQ.
5. The worker leases a target and rechecks account, scopes, policy and capabilities.
6. It reserves central rate/cost budget and creates an append-only attempt.
7. The adapter validates provider fields, receives a fresh short-lived media URL and
   publishes with the stable target idempotency key. If the provider returns a resumable
   operation capability, the adapter checkpoints it before the first media byte leaves
   Social MAN.
8. The worker stores provider IDs/result and emits the outcome in one transaction.
9. SSE reports a projection update; clients may reload authoritative target state.

Quota requirements are declared by the adapter before mutation. The worker serializes
deployment-wide bucket updates in PostgreSQL and records a unique debit per target,
attempt, provider bucket and quota window. An exhausted preflight moves the target to
`WAITING_RATE_LIMIT`, removes the not-yet-started attempt and schedules it for the
provider reset, so waiting does not burn through `maxAttempts`. Workspace UI reads only
a tenant projection; the shared deployment key/ledger is inaccessible to the API role.

## Idempotency and uncertain outcomes

The API requires `Idempotency-Key` for request creation and binds it to workspace,
requesting user, content and exact schedule/timezone. Key reuse with a changed request
is rejected. Each target receives a separate stable key derived from immutable target
identity—not attempt number. Both levels are uniquely constrained in PostgreSQL.
Provider-native idempotency is used where available.

Manual retry is accepted only for a terminal `FAILED` target, grants exactly one
further bounded attempt (up to the hard safety ceiling), and retains the same provider
idempotency identity. Cancel is accepted only while a target is `DRAFT`, `QUEUED`,
`WAITING_RATE_LIMIT` or `RETRYING`; Social MAN refuses cancellation once a worker has
entered provider dispatch because a late provider success must never be misreported as
cancelled. Both commands bind their idempotency key to job, target and action through an
audited transaction and emit workspace realtime events.

If a connection drops after bytes were sent, the attempt becomes `OUTCOME_UNKNOWN` and
the target `RECONCILING`. The worker queries upload/status/post listings with provider
request IDs before another publish. Blind retry is prohibited.

Provider operation checkpoints, such as a YouTube resumable upload URL, are authenticated
AES-256-GCM ciphertext bound to the workspace and target. They never enter BullMQ or API
responses, are limited to 64 KiB, are updated through the target lease compare-and-swap
and are erased after `PUBLISHED`. `RECONCILING` is itself leased and bounded by the
target's hard attempt limit, so an unknown outcome cannot loop forever.

YouTube custom thumbnails use a second checkpoint after `videos.insert` returns the
immutable video ID and before `thumbnails.set` starts. A retry therefore resumes only
the idempotent thumbnail assignment and cannot upload the video twice. The Composer and
API accept only separately inspected JPEG/PNG assets up to the official 2 MB limit;
the provider's channel-eligibility decision remains authoritative. Both upload costs
are reserved before the first mutation.

Meta's pull-based media APIs receive adapter-requested one-hour signed object URLs;
other adapters retain the 15-minute default. Instagram stores the returned media
container before polling it and checkpoints a `PUBLISHING` phase before
`media_publish`. Facebook Page text, image and normal-video writes likewise checkpoint
before the request. Facebook Reels persist `STARTING`, provider video/upload identity,
`UPLOADED` and `FINISHING` phases around Meta's start → transfer → finish protocol. Only
the transfer to the same provider video identity is automatically resumable; ambiguous
start or finish calls require reconciliation. The transfer URL is accepted only on
`https://rupload.facebook.com/video-upload/...`, preventing a provider response from
redirecting Page credentials to another host. Because these Graph mutations expose no
Social MAN idempotency key, a transport-ambiguous public mutation is not replayed. This
trades automatic liveness for protection against duplicate public posts.

## Retry classification

| Category | Default |
| --- | --- |
| `RATE_LIMIT` | wait until reset plus jitter; does not consume rapid retry loop |
| `NETWORK_ERROR` before send | bounded exponential retry |
| `NETWORK_ERROR` after possible send | reconcile first |
| `PLATFORM_ERROR` 5xx | retry only when operation semantics are known safe |
| `TOKEN_EXPIRED` | one coordinated refresh, then retry |
| `AUTH_ERROR`, `PERMISSION_ERROR` | stop, require account action |
| `VALIDATION_ERROR`, `MEDIA_ERROR` | stop until content/media changes |
| `UNKNOWN_ERROR` | conservative bounded retry or manual review |

Backoff uses full jitter with configuration per adapter/operation, a hard attempt and
elapsed-time limit, and a dead-letter record after exhaustion. Manual retry appends an
attempt and preserves all evidence.

## Implemented outbox foundation

The current dispatcher atomically claims eligible rows with `FOR UPDATE SKIP LOCKED`,
recovers expired claims and compares lease ownership on every result write. It publishes
only a validated `{ outboxEventId }` envelope to BullMQ with the event UUID as stable job
ID. Business retry accounting remains in PostgreSQL; exhausted events move to
`DEAD_LETTER` instead of looping forever. Shutdown stops new claims but finishes a
claimed batch so leases are not abandoned halfway through publication.

The target executor is implemented for the contract-tested MockPlatform path and the
fixture-tested YouTube resumable-upload path. It loads account variants, creates
append-only attempts, uses stable target idempotency, derives partial job status and
persists provider posts/outcome events atomically. Ready media is supplied through a
short-lived signed URL with its verified hash/probe metadata. YouTube queries the
provider-confirmed offset before every media transfer and resumes with an exact range.
Redis crash-window testing and live approved-account reconciliation remain release
gates; central quota reservation is implemented for Data/Analytics operations.

## Scheduling

The requested local date/time, IANA timezone and calculated UTC instant are stored.
Ambiguous/nonexistent daylight-saving times require an explicit UI choice. The database
timestamp is authoritative after scheduling. Workers lease due targets with a small
look-ahead; platform-native scheduling is an optional separate capability.
