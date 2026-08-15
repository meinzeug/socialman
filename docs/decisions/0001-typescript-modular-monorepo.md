# ADR 0001 — TypeScript modular monorepo

Status: Accepted, 2026-08-15

## Problem

The product needs a desktop-first UI, HTTP/OAuth/webhook API, asynchronous media and
provider workers, and reusable strict contracts without premature service complexity.

## Options

1. One Next.js application for UI, APIs and background work.
2. Independent microservices from the first commit.
3. One monorepo/modular codebase with separate web, API and worker processes.

## Decision

Use option 3: npm workspaces, Node.js 22 LTS and strict TypeScript. Next.js serves the
UI, Fastify serves public/backend APIs, and workers consume BullMQ jobs.

## Rationale and trade-offs

The processes isolate long-running work and scale independently, while shared packages
avoid network boundaries between every domain. This requires enforced dependency rules
and can later need service extraction, but durable events/outbox make that extraction
possible. A Next-only app was too coupled to media/workers; microservices would add
deployment, consistency and observability cost before product validation.
