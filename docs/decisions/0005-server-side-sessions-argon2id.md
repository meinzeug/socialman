# ADR 0005 — Server-side sessions and Argon2id

Status: Accepted, 2026-08-17

## Problem

Social MAN needs browser authentication that supports immediate revocation, workspace
role changes and auditable invalidation without exposing authorization state to a
client-controlled token. Local passwords must remain defensible after a database leak.

## Options

1. Stateless JWT access/refresh tokens containing roles and workspace claims.
2. Server-side opaque sessions with a database lookup.
3. Delegate all identity and sessions to an external identity provider immediately.

For passwords, the considered local hashes were bcrypt, scrypt and Argon2id.

## Decision

Use option 2 for the MVP. The browser receives 32 random bytes in an `HttpOnly`,
`SameSite=Lax` cookie (`Secure` and `__Host-` prefixed in production). PostgreSQL stores
only an HMAC-SHA-256 of the token plus expiry/revocation metadata. Unsafe authentication
requests require the exact configured application origin. Passwords use Argon2id with
64 MiB memory, three iterations and one lane.

Workspace roles are never placed in the cookie. Every workspace access loads active
membership server-side, applies deny-by-default RBAC and then establishes transaction-
local PostgreSQL RLS context.

## Rationale and trade-offs

JWTs reduce reads but make revocation and stale-role handling substantially harder;
their client-visible claims are also easy to misuse as authorization truth. An external
identity provider may be added later, but requiring it now would break credential-free
demo development. Server-side sessions add a database lookup and cleanup work, but make
logout, account disablement and role changes effective immediately and auditable.

Argon2id introduces a native dependency and deliberate CPU/memory cost. Those costs are
bounded by request/body limits and per-route login throttling and are preferable to a
fast password hash. Unknown accounts verify against a startup-generated dummy hash to
reduce timing-based user enumeration.
