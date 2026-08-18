# ADR 0009 — One multi-stage build with process-specific runtime targets

- **Status:** Accepted
- **Date:** 2026-08-18

## Problem

The npm workspace shares contracts and compiled packages, while API, worker, webhook and
web have different runtime privileges and dependencies. A single all-in-one container
would couple scaling and expose credentials across trust boundaries. Independently
maintained Dockerfiles would duplicate dependency resolution and easily drift.

## Options

1. One container running every process.
2. A separate Dockerfile and install for each process.
3. One pinned, multi-stage Dockerfile with common build/prod-dependency stages and
   minimal process-specific targets.

## Decision

Use option 3. `api`, `worker`, `webhook`, `database-tooling` and `web` are separate
targets. Runtime containers use the unprivileged Node user and a read-only root
filesystem. Only the worker image includes FFmpeg and receives a larger ephemeral `/tmp`.
The Next.js target consumes standalone output. Compose runs migrations and the explicit
demo seed as one-shot dependencies before application services.

The Node/Alpine patch tag is pinned and updated deliberately with lockfile, build and
security-scan evidence. Production deploys these targets independently and does not use
the development passwords or automatic seed from local Compose.

## Consequences

- Processes scale and receive secrets independently; webhook ingress never receives
  session/OAuth credential stores and the API never receives the worker DB credential.
- Shared layers keep local and CI builds efficient, but any dependency change rebuilds
  all runtime targets.
- The worker image is larger because of FFmpeg. Its scratch quota must be sized for
  media and privacy exports.
- Docker/BuildKit image, SBOM and vulnerability verification remains mandatory in CI;
  source-level validation cannot substitute for executing the container engine.
