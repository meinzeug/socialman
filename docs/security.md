# Security Baseline

This is an architecture threat review, not a claim that a future deployment has passed
a penetration test.

## Threats and required controls

| Threat                       | Controls                                                                                                                   |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| OAuth CSRF/code interception | hashed one-time state, PKCE where supported, exact redirect allowlist, short expiry, atomic callback consume               |
| Token/secret leakage         | server-only exchange, envelope encryption, KMS key versions, rotation locks, log/error/queue redaction, secret scanning    |
| CSRF/session attacks         | `HttpOnly`, `Secure`, appropriate `SameSite`, origin and CSRF token checks, rotation and revocation                        |
| XSS                          | escaped text, no raw provider HTML, CSP, sanitized rich content, safe link handling                                        |
| SQL injection                | typed/parameterized access, no untrusted raw SQL, least-privilege DB roles                                                 |
| IDOR/cross-tenant access     | server-derived workspace, resource authorization, composite tenant keys, RLS and negative tests                            |
| Webhook forgery/replay       | raw-body signature, timestamp window, constant-time compare, event/hash dedupe, secret overlap rotation                    |
| SSRF                         | approved provider hosts/endpoints, HTTPS, DNS/IP checks, redirect/body/time limits, private-network deny by default        |
| File upload attacks          | direct quarantine upload, magic-byte/probe/scan, immutable hashes, sandboxed FFmpeg without network, resource limits       |
| Queue/retry abuse            | ID-only payloads, signed/internal context, leases, hard attempts/time budget, account/platform concurrency limits          |
| Prompt injection             | system/data separation, bounded untrusted JSON, strict schema, tool allowlist, policy gate, no AI credentials to platforms |
| Broken access control        | deny-by-default RBAC plus brand/account grants, executor-time recheck, auditable admin changes                             |
| Rate/cost abuse              | API/user/workspace/account limits, quota reservation, spend caps and circuit breakers                                      |

## Credential envelope

Tokens and AI keys are encrypted using authenticated encryption (AES-256-GCM) with a
random data key per credential record. The data key is wrapped by a KMS/secret-manager
key. Database columns store ciphertext, nonce, authentication tag, wrapped data key and
key version. Plaintext exists only in bounded server memory for the provider call and is
never cached in Redis.

The implemented local key-encryption-key provider requires exact canonical 32-byte
base64 keys. It gives writers one active version and accepts up to ten decrypt-only
historical versions for zero-downtime rotation. Its interface is the seam for a
production KMS/HSM wrapping implementation; production key material must be injected by
a secret manager rather than committed or baked into an image. OAuth state is
hashed, the PKCE verifier is separately encrypted with authenticated binding to its
state record, and the callback claim is an atomic one-time update. Disconnect uses the
official revocation endpoint when the provider exposes one and destroys the local
credential envelope after success.

Refresh workers lease due ciphertext rows with `FOR UPDATE SKIP LOCKED`; completion is
compare-and-swap bound to the claim owner. A rotated access/refresh pair is encrypted
into a new data-key envelope before the transaction replaces the old one. Transient
provider errors use bounded exponential backoff, while an authenticated `invalid_grant`
marks the account for reauthorization and emits a non-secret notification.

Resumable publishing capabilities are treated as bearer secrets. The adapter gives the
worker only a bounded structured checkpoint; it is encrypted with authenticated binding
to `workspaceId` and `publishingTargetId` before any media transfer, never placed in a
queue payload or response, and destroyed after confirmed publication. Provider-returned
upload URLs must pass an adapter-specific HTTPS host allowlist before either status or
media requests are made.

Local development may load secrets from ignored `.env`; `.env.example` contains only
non-production placeholders. Production startup rejects placeholder/weak values.

API and worker configuration loaders remove credentials that belong exclusively to the
other process. Local PostgreSQL uses separate owner, `NOBYPASSRLS` API and cross-tenant
worker roles. The owner URL is used by migration tooling only.

## Implemented session boundary

Local passwords are hashed with Argon2id (64 MiB, three iterations, one lane). Unknown
users are checked against a startup-generated dummy hash and all credential failures use
one public error. Login has a separate rate budget and a 1 KiB password input ceiling.

Sessions are 256-bit random opaque values. Only an HMAC-SHA-256 token digest is stored;
logout and account disablement therefore take effect server-side without waiting for a
signed client token to expire. Production cookies use the `__Host-` prefix plus
`Secure`, `HttpOnly`, `SameSite=Lax` and path `/`. Login/logout require an exact Origin
match, responses are non-cacheable, and audit events retain only HMAC fingerprints of
IP/user agent. Workspace roles are loaded from active membership records on each
authorization boundary and are not trusted from browser state.

The demo bootstrap is a separate command, requires `DEMO_MODE=true`, refuses production
and connects only through `DATABASE_MIGRATION_URL`. Its documented local password is a
development fixture, never a production fallback; no real provider credential is seeded.

The Next.js 16 web boundary generates a new request nonce in `proxy.ts`, forces dynamic
rendering and applies the nonce automatically to framework/page scripts and styles.
Production CSP uses `strict-dynamic` and contains neither `unsafe-inline` nor
`unsafe-eval`; direct network access is limited to the configured API and public S3 API
origins. Object/frame embedding, foreign base URLs and foreign form targets are denied.
Development alone permits the debugging exceptions required by React/Next.js. CI checks
the rendered header and verifies that the nonce is actually present on emitted scripts.

## Webhook boundary

Each platform route has a small raw-body limit and provider-specific verifier. JSON
parsing and account lookup happen only after raw-body signature validation. The Meta
verifier uses constant-time HMAC-SHA-256 comparison; because Meta's signature contains
no signed timestamp, replay protection comes from deterministic per-change deduplication.
A verified payload is encrypted and committed before acknowledgment, then wakes
idempotent official-API reconciliation. Signature failure responses are deliberately
unspecific. The isolated ingress role bypasses RLS only to resolve installations and has
explicit grants limited to accounts, webhook events, sync cursors and outbox records.

## Media boundary

User filenames never become object keys or shell arguments. FFmpeg/ffprobe are invoked
with argument arrays under a dedicated unprivileged identity, read-only input, output
quota, CPU/memory/process/wall limits and no network. Outputs are re-probed before being
marked ready. Presigned URLs are short-lived and scoped to one object/method.

## AI boundary

Comments, author names and raw platform fields are attacker-controlled. They cannot
select models/endpoints/tools or alter system prompts. Structured output is parsed with
strict schemas and stored as a proposal. The policy/executor layers independently reject
unsupported, unauthorized or stale actions.

OpenAI/OpenRouter endpoints are fixed and custom compatible endpoints require an exact
HTTPS allowlist match. Redirects and oversized responses fail closed; upstream bodies
are never copied into public errors. Provider keys are encrypted with record-bound
authenticated encryption and decrypted only in bounded worker memory. Strict JSON
Schema is requested from the provider and Zod validates the returned data again.

Paid calls use a PostgreSQL-serialized monthly reservation. The reserved bound uses
input UTF-8 bytes as a conservative token ceiling and the configured maximum output;
retries reuse it, completion reconciles actual usage, missing usage remains conservatively
charged, and terminal failure releases it. Price/currency/version are frozen on the
reservation and usage record. This prevents parallel workers from racing past the hard
cap and prevents unknown prices from silently being interpreted as free.

## Logging

Allowlisted structured fields include request/correlation/workspace/account/job IDs,
platform, operation, duration and safe error category. Denylisted keys include token,
authorization, cookie, secret, password, code verifier, webhook signature, signed URL
and raw comment/content bodies. Provider error bodies are redacted before persistence.

Deployment-wide provider quota buckets are writable only by the cross-workspace worker;
the API role is explicitly revoked. Tenant-owned debit evidence has RLS, while the UI
receives a separately keyed workspace snapshot without the shared project bucket key.
Quota reservation happens before provider mutation and is idempotent within the provider
window; a crash can conservatively overcount but cannot overspend the configured budget.
The same ledger covers publishing targets, sync cursors and moderation actions. Provider
JSON bodies are streamed through an explicit size ceiling and never copied into public
errors; ambiguous comment writes are terminal for operator reconciliation rather than
blindly retried.
Analytics responses use the same bounded JSON reader. Only allowlisted metric names and
validated numeric/day cells cross the adapter boundary; monetary and arbitrary filter
metrics cannot be requested through the current worker profile.

Prometheus export is disabled by default and authenticated with a distinct strong bearer
secret when enabled. It exports only process data and bounded route-template/status
labels—never workspace, account, user, content or request identifiers. The scrape route
must remain behind private TLS ingress and network policy.

## Privacy lifecycle boundary

Portable exports explicitly exclude all credential, PKCE, wrapped-key and encrypted
webhook fields before serialization. Archives are private objects with SHA-256 evidence,
short-lived signed downloads and automatic expiry. Workspace deletion has an OWNER-only
exact-slug confirmation and seven-day grace period; central RBAC freezes new writes as
soon as it is scheduled. External token revocation precedes local envelope destruction,
and object deletion precedes the transactional relational cascade. The surviving
receipt contains a one-way workspace identifier and is not selectable by the API role.

Backup expiry is an infrastructure obligation and is never represented as immediate
physical deletion. Restore procedures must replay deletion receipts before restored
data becomes available. Logical dumps and the receipt ledger are separately encrypted
with AES-256-GCM, verified before restore, and decrypted only in private temporary
storage. Restore tooling refuses an active-looking target name and requires an exact
operator confirmation. See [privacy.md](privacy.md) and [operations.md](operations.md).

## Review gates

The dependency tree currently pins `deepmerge-ts` 8.0.1 through an npm override because
the Prisma configuration dependency otherwise resolves a release with a high-severity
advisory. Prisma schema validation, build/tests and `npm audit --omit=dev` must remain
green until Prisma removes the need for that override.

Before controlled beta: dependency/container/secret scans, tenant/IDOR tests, OAuth and
webhook replay tests, malicious media corpus, SSRF suite, AI adversarial corpus, backup/
restore, key rotation, deletion exercise and manual penetration review must pass.

CI additionally runs GitHub CodeQL extended/security-and-quality queries over executable
source and emits a CycloneDX SBOM for each runtime image. All referenced actions are
immutable-SHA pinned; dependency, base-image and action updates are proposed through
Dependabot and must pass the same gates.
