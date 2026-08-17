# Social MAN

Social MAN is a planned social-media operations platform built around four principles:

- **One input → many networks**
- **One inbox → all communities**
- **One AI layer → all accounts**
- **One dashboard → complete control**

The repository contains the architecture baseline, strict domain/provider contracts,
the initial tenant-aware PostgreSQL schema, a hardened Fastify API with server-side
authentication/RBAC and a durable outbox dispatcher foundation. Platform differences
are intentionally represented through capability-aware adapters; Social MAN never
simulates unavailable APIs through scraping.

## Current scope

The MVP targets a working vertical slice with a mock platform first, followed by
YouTube and Meta (Instagram/Facebook). TikTok is prepared architecturally but its
commercial comment-management limitations are explicit.

Start with:

- [Software concept](docs/SOCIAL-MAN-CONCEPT.md)
- [Implementation plan](docs/IMPLEMENTATION-PLAN.md)
- [Platform capability matrix](docs/platform-capabilities.md)
- [Repository audit](docs/repository-audit.md)
- [Architecture](docs/architecture.md)

## Local foundation commands

```bash
cp .env.example .env
npm install
npm run build
npm run check
```

Infrastructure can be started with `docker compose up -d` once Docker is installed.
On a fresh PostgreSQL volume, apply the committed migrations with
`npm run db:migrate:deploy`, then create the credential-free fixture with
`npm run db:seed`. The local database bootstrap creates separate owner, API and
cross-workspace worker roles; application traffic never uses the owner role. Demo login
defaults are documented in `.env.example` and are rejected in production mode.

The built operational processes can then be started in separate terminals:

```bash
node --env-file=.env apps/api/dist/server.js
node --env-file=.env apps/worker/dist/server.js
```

No real social-media credentials are required for the mock-based foundation.

## Status

This project is still in the foundation phase; business endpoints, the web UI and queue
consumers are not implemented yet. Demo data is available, but a passing mock does
**not** imply that a real platform integration has been approved or credential-tested.
Live integration status and prerequisites are tracked in
`docs/platform-capabilities.md`.
