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

## Rationale and trade-offs

SSE fits one-way status streams and common HTTP infrastructure with less protocol and
authorization complexity. It does not solve future collaborative editing or high-volume
bidirectional Twitch chat; those can introduce WebSockets behind the same event
projection when justified.
