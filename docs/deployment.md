# Deployment and Local Development

## Local foundation

Prerequisites: Node.js 22.20+, npm 10.9+, Docker with Compose, and FFmpeg/ffprobe for
future media-worker tasks.

```bash
cp .env.example .env
npm install
docker compose up -d
npm run check
```

The current Compose baseline starts PostgreSQL, Redis and MinIO. Application containers
are introduced with their owning implementation tasks; the current repository does not
pretend that placeholder web/API/worker services exist.

At the 2026-08-15 audit host, Node.js 22.23.1 and FFmpeg 6.1.1 were available, but the
Docker CLI was not installed. Consequently Compose syntax/image startup and live
PostgreSQL/Redis/MinIO integration were not executable on that host. They must be tested
in CI or on a Docker-capable developer machine before Task 1.2 is complete.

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
