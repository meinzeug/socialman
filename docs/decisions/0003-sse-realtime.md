# ADR 0003 — Server-Sent Events for MVP realtime

Status: Accepted, 2026-08-15

## Problem

Publishing, comment and moderation status should update without page reload. Initial
traffic is predominantly server-to-browser.

## Options

Polling, Server-Sent Events, or WebSockets.

## Decision

Use authenticated SSE with resumable event IDs, heartbeats and a polling fallback.
Keep commands on REST endpoints.

The first implementation reads the durable tenant-filtered outbox cursor from
PostgreSQL. This preserves reconnect semantics even when API instances restart. Clients
subscribe to `/api/v1/workspaces/:workspaceId/events/stream`; the JSON `/events`
endpoint is the degradation fallback. Event messages intentionally contain only event
and aggregate identifiers, and the browser reloads authoritative projections.

## Rationale and trade-offs

SSE fits one-way status streams and common HTTP infrastructure with less protocol and
authorization complexity. It does not solve future collaborative editing or high-volume
bidirectional Twitch chat; those can introduce WebSockets behind the same event
projection when justified.

At higher connection counts, PostgreSQL polling may be replaced by a Redis/NATS fan-out
while retaining the database cursor for recovery. Per-instance connection limits,
heartbeats, proxy-buffer disabling and slow-client termination bound the initial
implementation.
