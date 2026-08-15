# Repository Audit

Status: 2026-08-15  
Repository: `meinzeug/socialman`  
Branch: `main`

## Executive summary

The repository was a clean greenfield repository. It contained one tracked file,
`README.md`, whose complete content was `# socialman`. No implementation or
configuration existed that needed to be migrated or preserved.

## Inspected state

| Area | Finding |
| --- | --- |
| Git | Clean `main`, tracking `origin/main` |
| History | One commit: `3082769 Initial commit` |
| Remote | `https://github.com/meinzeug/socialman` |
| Files | Only `README.md` outside `.git` |
| JavaScript/TypeScript | No `package.json`, lockfile, source, build or TS config |
| Framework | None |
| Dependencies | None |
| Environment | No `.env`, example or secret files |
| Containers | No Dockerfile or Compose file |
| Database | No schema, migrations or client |
| Queues/storage | None |
| Tests/CI | None |
| Documentation | No project documentation beyond the title |
| Local runtime | Node.js 22.23.1, npm 10.9.8, FFmpeg 6.1.1; Docker CLI unavailable during audit |

Repository-wide searches also found no applicable `AGENTS.md` in this repository's
directory hierarchy.

## What can remain

- The repository, remote, `main` branch and history.
- The product name represented by the README title.
- Node.js 22 is a suitable LTS baseline for the first implementation phase.

There are no existing components, APIs, schemas or tests to preserve.

## What must change

- Replace the placeholder README with onboarding and project status.
- Establish a strict TypeScript workspace with reproducible dependency versions.
- Add the documented modular architecture, contracts and testing baseline.
- Add local PostgreSQL, Redis and S3-compatible storage services.
- Add secret-safe environment configuration and ignore rules.
- Introduce CI only after the local quality gate is stable.

## What is missing

Everything below was absent at audit time:

- authentication, users, workspaces and authorization;
- platform and AI provider abstractions;
- database schema and migrations;
- API, web app and worker processes;
- publishing, media, inbox, moderation and analytics domains;
- observability, health checks and audit logging;
- test data, mock adapters and demo mode;
- security/privacy controls and deployment documentation.

## Consequence

Social MAN can choose a coherent architecture without migration constraints. The
implementation still proceeds incrementally: contracts and a mock vertical slice
come before live platform code, and platform capabilities are based only on official
APIs recorded in the capability matrix.
