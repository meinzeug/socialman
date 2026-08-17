# Deployment and Local Development

## Local foundation

Prerequisites: Node.js 22.20+, npm 10.9+, Docker with Compose, and FFmpeg/ffprobe for
future media-worker tasks.

```bash
cp .env.example .env
npm install
docker compose up -d
npm run db:migrate:deploy
npm run db:seed
npm run check
```

The current Compose baseline starts PostgreSQL, Redis and MinIO. PostgreSQL initialization
creates distinct migration-owner, RLS-constrained API and narrowly privileged
cross-workspace worker roles. Role initialization only runs on a fresh database volume.
The idempotent demo seed requires `DEMO_MODE=true`, refuses production and creates one
owner/workspace, three brands, six Mock accounts, twenty posts, two hundred comments,
analytics and twenty-five human-review moderation items.

The API and outbox worker are real host processes, but application containers and the web
app are not present yet. After `npm run build`, start them separately with:

```bash
node --env-file=.env apps/api/dist/server.js
node --env-file=.env apps/worker/dist/server.js
```

At the 2026-08-17 implementation host, Node.js and FFmpeg were available, but the Docker
CLI was not installed. A disposable isolated PostgreSQL 16 cluster was therefore used
to apply all migrations, run the seed twice, verify fail-closed/correct/wrong-workspace
RLS behavior and execute real login/session/logout queries through `socialman_app`.
The target PostgreSQL 17 Compose image, Redis and MinIO still require Docker/CI testing.
With those dependencies unavailable, `/health` stayed `200`, `/ready` returned a
sanitized `503`; the worker showed sanitized exponential backoff and graceful shutdown.

## Production topology

- stateless `web` and `api` containers behind TLS ingress;
- separate worker deployments for outbox, publishing/sync/AI and resource-heavy media;
- managed PostgreSQL with PITR, managed Redis, private S3-compatible storage;
- secret manager/KMS injected identities, never baked environment files;
- one controlled migration job per release;
- private networking/egress policy, non-root read-only containers and ephemeral scratch;
- OpenTelemetry collector and alert/metric destinations.

## Health

`/health` checks only the process event loop. `/ready` checks database, Redis and object
storage with tight timeouts. Platform and AI provider problems appear as degraded
account/provider health and alerts; they do not make the complete application unready.

## Release procedure

1. build and verify immutable images/SBOM/signatures;
2. restore-test latest backup on schedule and verify migration on a production-like copy;
3. run expand migration;
4. deploy API/workers with backward-compatible event/schema readers;
5. deploy web;
6. observe queue age/error/quota/token dashboards;
7. run contract smoke tests with isolated accounts;
8. contract/remove old schema only in a later release.

Rollback never reverses a destructive migration. Publishing workers are drained before
incompatible adapter/state changes.
