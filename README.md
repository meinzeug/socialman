# Social MAN

Social MAN is a planned social-media operations platform built around four principles:

- **One input → many networks**
- **One inbox → all communities**
- **One AI layer → all accounts**
- **One dashboard → complete control**

The repository currently contains the architecture baseline and the first foundation
packages. Platform differences are intentionally represented through capability-aware
adapters; Social MAN never simulates unavailable APIs through scraping.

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
npm run check
```

Infrastructure can be started with `docker compose up -d` once Docker is installed.
No real social-media credentials are required for the mock-based foundation.

## Status

This project is in the foundation phase. A passing mock does **not** imply that a
real platform integration has been approved or credential-tested. Live integration
status and prerequisites are tracked in `docs/platform-capabilities.md`.
