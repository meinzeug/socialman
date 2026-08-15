# ADR 0004 — Structured capability descriptors

Status: Accepted, 2026-08-15

## Problem

Platform support depends on operation, scopes, account type, role, review tier, quota
and current health. A Boolean such as `comments: true` would create unsafe UI and worker
assumptions.

## Options

1. Hard-coded UI platform conditionals.
2. Boolean adapter feature flags.
3. Structured declared and effective capability descriptors.

## Decision

Use option 3 with `SUPPORTED`, `RESTRICTED`, `UNSUPPORTED` and `UNKNOWN`, plus scope,
restriction and official-source evidence. Compute an account-specific effective snapshot
and recheck mutations at execution time.

## Rationale and trade-offs

This accurately models YouTube moderation states, Meta review/account constraints and
TikTok comment absence. It costs more schema/UI work, but avoids misleading controls and
keeps platform policy out of application-core conditionals.
