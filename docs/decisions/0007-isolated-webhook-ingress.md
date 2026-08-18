# ADR 0007 — Isolate public webhook ingestion

## Status

Accepted — 2026-08-18

## Problem

Provider callbacks arrive without a Social MAN session and must resolve an external
account across all workspaces. The normal API database role is deliberately constrained
by forced workspace RLS, while the worker role has broad cross-tenant access and provider
credentials. Putting callback lookup into either process would weaken an existing trust
boundary. A single provider account can also be connected to more than one workspace,
so globally unique delivery hashes would incorrectly suppress tenant fan-out.

## Options

1. Accept callbacks in the session API and grant its role RLS bypass.
2. Accept callbacks in the worker and expose it publicly.
3. Add a small public ingress process with its own narrowly granted cross-tenant role.
4. Store one global event and resolve tenant recipients later.

## Decision

Use option 3. `apps/webhook` receives only provider callbacks and health probes. It has
no session secret, OAuth credentials or publishing operations. Meta verification uses
the exact bounded raw body and a constant-time `X-Hub-Signature-256` comparison before
JSON parsing or account lookup. The ingress fans a verified change out to every matching
active account, encrypts its normalized evidence, and deduplicates on
`(workspaceId, socialAccountId, deduplicationKey)`.

Comment-related events invalidate the leased comment cursor and schedule immediate full
official-API reconciliation. This avoids trusting an evolving webhook payload as the
canonical comment representation. The event and wake-up commit before a success
response; duplicate deliveries still receive success.

## Trade-offs

- The webhook role must bypass RLS to resolve installations, but migrations revoke
  default access and grant only the required account, event, cursor and outbox tables.
- A callback can trigger an additional API reconciliation and consume quota. Dedupe and
  one wake-up per account/change bound that cost; future direct event projections may
  reduce it after live fixture coverage exists.
- Meta HMAC signatures do not contain a signed timestamp. Deterministic event dedupe is
  therefore the replay control; providers with signed timestamps must also enforce a
  clock window in their own verifier.
- The extra process adds deployment and monitoring surface, while materially reducing
  the blast radius of the public unauthenticated endpoint.
