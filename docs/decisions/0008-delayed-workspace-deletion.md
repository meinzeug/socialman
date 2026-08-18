# ADR 0008 — Delayed, freeze-first workspace deletion

- **Status:** Accepted
- **Date:** 2026-08-18

## Problem

Immediate synchronous deletion gives an OWNER no recovery window, can time out while
revoking many provider grants or deleting large object sets, and can leave relational
and external state inconsistent. Keeping a writable workspace during an asynchronous
grace period can create new data after the deletion inventory was formed.

## Options

1. Delete synchronously in the API request.
2. Mark for deletion but allow normal writes until the worker starts.
3. Freeze writes immediately, permit reads/cancellation for seven days, then run a
   retry-safe external-cleanup state machine followed by one relational cascade.

## Decision

Use option 3. The authorization service centrally permits only `WORKSPACE_READ` and
`WORKSPACE_DELETE` once `deletionScheduledAt` exists. The API cancels outstanding
publishing work in the scheduling transaction. After seven days a versioned worker
lease revokes credentials, deletes object-storage references and then deletes the
workspace transactionally. A global API-inaccessible receipt retains only hashed and
minimal completion evidence. Backups expire separately under a documented maximum and
restores must reapply receipts.

## Consequences

- The user receives a clear cancellation window and no new tenant mutations race the
  cleanup.
- External cleanup is idempotent and recoverable, but the workspace remains frozen
  during terminal failures until an OWNER cancels or an operator resolves them.
- Provider revocation cannot be guaranteed when a provider is unavailable or offers no
  official revoke operation; local credentials are still destroyed and the limitation
  is recorded without retaining tokens.
- A receipt states application completion and expected backup expiry; infrastructure
  must separately prove immutable backup expiration.
