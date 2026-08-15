# ADR 0002 — PostgreSQL outbox with BullMQ

Status: Accepted, 2026-08-15

## Problem

Publishing and moderation must survive process/Redis failures without executing
provider mutations twice or losing committed requests.

## Options

1. Enqueue directly after a database write.
2. Use PostgreSQL as the queue.
3. Store a transactional outbox in PostgreSQL and deliver work through BullMQ/Redis.

## Decision

Use option 3. Business state and outbox event commit together; a dispatcher repeatedly
delivers event IDs to BullMQ. Workers are idempotent and persist outcomes in PostgreSQL.

## Rationale and trade-offs

Direct enqueue has a commit/enqueue loss window. PostgreSQL-only queues simplify local
dependencies but provide weaker workload isolation and scheduling ergonomics for the
expected media/provider jobs. The chosen design adds a dispatcher and duplicate
handling, but preserves truth in PostgreSQL while using BullMQ's operational controls.
