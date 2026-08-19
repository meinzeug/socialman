# Deployment and Local Development

## Local foundation

Prerequisites: Node.js 22.20+, npm 10.9+, Docker with Compose, and FFmpeg/ffprobe for
media-worker inspection and transcoding.

```bash
cp .env.example .env
npm install
docker compose up -d
npm run db:migrate:deploy
npm run db:seed
npm run check
```

The Compose stack starts PostgreSQL, Redis, MinIO, migrations, the idempotent demo seed,
API, worker and Next.js web application. A one-shot MinIO setup service creates the
private bucket and local browser-upload CORS policy. PostgreSQL initialization creates
distinct migration-owner, RLS-constrained API and narrowly privileged cross-workspace
worker roles. Role initialization only runs on a fresh database volume.
The idempotent demo seed requires `DEMO_MODE=true`, refuses production and creates one
owner/workspace, three brands, six Mock accounts, twenty posts, two hundred comments,
analytics and twenty-five human-review moderation items.
The web image receives the same value as the explicit `NEXT_PUBLIC_DEMO_MODE` build
argument. Only that non-production build prefills and displays the documented demo
login; the default standalone production build contains neither.
`S3_ENDPOINT` is the private server-to-storage address. `S3_PUBLIC_ENDPOINT` is used
only when signing browser/provider URLs and therefore defaults to `http://localhost:9000`
in Compose instead of leaking the internal `minio` hostname. Production requires an
HTTPS public media origin; network policy should keep the private endpoint inaccessible
from browsers.

Build the web image with `NEXT_PUBLIC_API_BASE_URL` and
`NEXT_PUBLIC_MEDIA_ORIGIN` set to the exact externally reachable origins. The strict
request-nonce CSP permits connections only to those values. A wrong build-time origin
therefore fails closed in the browser rather than silently widening egress. Nonce-based
CSP makes pages dynamically rendered; size the web service accordingly and do not cache
personalized HTML at a CDN.

The same processes can be started on the host after `npm run build`:

```bash
node --env-file=.env apps/api/dist/server.js
node --env-file=.env apps/worker/dist/server.js
node --env-file=.env apps/webhook/dist/server.js
npm run start --workspace @social-man/web
```

`Dockerfile` provides separate `api`, `worker`, `webhook`, `database-tooling` and `web`
targets from one pinned multi-stage build. Containers run as the unprivileged Node user,
with read-only root filesystems and bounded ephemeral scratch in Compose. The webhook is
behind the `meta` profile because it must not start without independently configured
Meta webhook secrets:

```bash
docker compose --profile meta up -d
```

Local ports bind to loopback by default. Set `APP_BIND_ADDRESS` or
`INFRA_BIND_ADDRESS` only when LAN exposure is intentional and protected by a firewall.
`/metrics` remains unregistered unless `METRICS_ENABLED=true`; production additionally
requires a strong `METRICS_BEARER_TOKEN`. Expose it only to the private scraper over TLS,
prefer a mounted token file on the Prometheus side and see
[observability.md](observability.md) for labels and alert inputs.
Optional OTLP tracing uses the official zero-code runtime included in server images.
Enable it only with the documented `OTEL_NODE_OPTIONS` preload, a private TLS collector
endpoint and secret-manager-injected headers. It is intentionally off in local/default
Compose runs, so an absent collector cannot add retry noise or alter readiness.

Live YouTube OAuth is disabled by default. Enabling it requires
`ENABLE_YOUTUBE=true`, `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, and the exact
`${API_BASE_URL}/api/v1/oauth/youtube/callback` registered in Google Cloud. The client
secret and canonical 32-byte-base64 `TOKEN_ENCRYPTION_KEY` are server-only. Give every
active key a unique `TOKEN_ENCRYPTION_KEY_VERSION`. During rotation, inject earlier
versions only through the secret-manager-owned `TOKEN_DECRYPTION_KEYS` JSON object;
writers always use the active version while all three processes can read unexpired
historical envelopes. Never commit the keyring to an environment file. Provider
approval and a successful isolated-channel contract run remain release evidence; merely
setting the variables is not sufficient.

Meta OAuth is also disabled by default. `ENABLE_META=true` additionally requires
`META_APP_ID`, `META_APP_SECRET` and `META_LOGIN_CONFIGURATION_ID`. Register the exact
Facebook and Instagram callback URLs shown in `.env.example`. `META_GRAPH_VERSION` is
deliberately pinned (`v26.0`, released 2026-07-29) and must be upgraded only after a
changelog/capability review and fixture/live-account regression run. External customers
still require the relevant Advanced Access/App Review and normally Business
Verification; configuration alone does not grant API access.

Meta callback delivery uses the separate `WEBHOOK_DATABASE_URL` role and listener on
`WEBHOOK_PORT` (default `3002`). Configure an independently generated
`META_WEBHOOK_VERIFY_TOKEN` and the exact HTTPS callback paths
`/webhooks/meta/facebook` and `/webhooks/meta/instagram`. The ingress receives no OAuth
credentials or session secret. Its database role is `BYPASSRLS` solely for cross-tenant
installation lookup and is explicitly restricted by migration grants.

External AI providers are configured in the authenticated AI Control Center, not in
client environment variables. OpenAI and OpenRouter use fixed official HTTPS bases.
Self-hosted/OpenAI-compatible bases must be enumerated exactly in the server/worker
`AI_ALLOWED_ENDPOINTS` value (comma separated); an empty value denies every custom
endpoint. API keys are envelope-encrypted with the active `TOKEN_ENCRYPTION_KEY` version locally and the
production KMS implementation in managed environments. Record a dated per-model input
and output price before enabling a monthly budget. Egress policy should independently
allow only the same hosts. Provider credentials, privacy/DPA acceptance and an isolated
structured-output contract run remain deployment-specific release evidence.

`YOUTUBE_ALLOW_PUBLIC_UPLOADS` must remain `false` until Google's upload audit has passed
for the deployed API project. The worker then forces `private` even when the requested
variant says `public` or `unlisted`. Changing the flag requires recorded audit evidence,
an isolated-channel publish/reconcile smoke test and quota alerting.
`YOUTUBE_UPLOAD_DAILY_LIMIT` must match the deployed Google project's current
`videos.insert` allocation (default 100). A value larger than the Cloud Console grant can
only weaken preflight protection; it does not increase provider quota.

At the 2026-08-18 implementation host, Node.js and FFmpeg were available, but the Docker
CLI was not installed. A disposable isolated PostgreSQL 16 cluster was therefore used
to apply all migrations, run the seed twice, verify fail-closed/correct/wrong-workspace
RLS behavior and execute real login/session/logout queries through `socialman_app`.
The target PostgreSQL 17 Compose image, Redis and MinIO still require Docker/CI testing
on this host because the Docker CLI is unavailable.
With those dependencies unavailable, `/health` stayed `200`, `/ready` returned a
sanitized `503`; the worker showed sanitized exponential backoff and graceful shutdown.
The complete 29-migration chain, demo seed and restricted-role privacy/AI lifecycle were
also rerun from an empty database after reproducing the Compose role/bootstrap order.

Encrypted logical database backups, the independently encrypted deletion-receipt ledger
and guarded isolated restore drills are available through `npm run backup:database`,
`npm run backup:deletion-receipts` and `npm run restore:drill`. The real PostgreSQL drill
authenticates both encrypted artifacts, verifies dump hashes, restores in one transaction
and re-applies post-backup workspace deletions. See [operations.md](operations.md) for
required immutable storage, key custody, schedules and promotion checks.

Privacy export workers require private ephemeral scratch sized for one complete
workspace export plus archive overhead. Apply a filesystem quota, encrypt the worker
volume, remove it on restart and permit egress only to PostgreSQL, configured OAuth
revocation endpoints and private object storage. Configure object lifecycle as a second
line of defense for `workspaces/*/privacy/exports/*`. Backup lifecycle must be no longer
than each workspace's recorded `backupMaximumDays`; after restore, replay deletion
receipts before opening traffic.

## Production topology

- stateless `web` and `api` containers behind TLS ingress;
- separate worker deployments for outbox, publishing/sync/AI and resource-heavy media;
- managed PostgreSQL with PITR, managed Redis, private S3-compatible storage;
- secret manager/KMS injected identities, never baked environment files;
- one controlled migration job per release;
- private networking/egress policy, non-root read-only containers and ephemeral scratch;
- OpenTelemetry collector and alert/metric destinations.

The `worker_heartbeats` table provides a least-privilege liveness signal. `/ready`
reports worker freshness as a non-critical check: a stopped worker degrades async
processing but does not make synchronous API reads unavailable. Orchestration should
alert on this check and queue age rather than restart a healthy API.

## Health

`/health` checks only the process event loop. `/ready` checks database, Redis and object
storage as critical dependencies and current worker heartbeats as a non-critical
dependency, all with tight timeouts. Platform and AI provider problems appear as
degraded account/provider health and alerts; they do not make the complete application
unready.

## Release procedure

1. build and verify immutable images/SBOM/signatures;
2. restore-test latest backup on schedule and verify migration on a production-like copy;
3. run expand migration;
4. deploy API/workers with backward-compatible event/schema readers;
5. deploy web;
6. observe queue age/error/quota/token dashboards;
7. run contract smoke tests with isolated accounts;
8. verify export, workspace deletion and restored-backup re-deletion exercises;
9. contract/remove old schema only in a later release.

Rollback never reverses a destructive migration. Publishing workers are drained before
incompatible adapter/state changes.

The committed CI pipeline repeats application gates, PostgreSQL integration tests, the
encrypted recovery drill, every production image build and HIGH/CRITICAL container
scans. It also starts the target Compose topology and executes the Playwright vertical
journey, WCAG checks and responsive page sweep. Local Docker was unavailable on the
implementation host; container build and runtime evidence must therefore come from that
required CI job before deployment.
