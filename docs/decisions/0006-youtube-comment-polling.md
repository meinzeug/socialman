# ADR 0006 — YouTube comments use incremental polling plus full reconciliation

## Status

Accepted — 2026-08-18

## Problem

YouTube WebSub announces channel video changes, not comments. The Data API can order
comment threads by time but exposes no channel-wide `publishedAfter` parameter, and new
replies may belong to old top-level threads. A permanent full crawl on every short poll
would waste the deployment quota; a pure high-water scan can miss those late replies.

## Options

1. Continuously crawl every thread and reply page.
2. Stop at a local high-water mark and accept permanently missed late replies.
3. Use fast incremental scans and periodically perform a complete reconciliation.
4. Scrape YouTube Studio or undocumented endpoints.

## Decision

Use option 3. Each account/resource has a leased, versioned cursor. Incremental scans
stop when ordered top-level resources cross the prior cycle high-water mark, while a
configurable full scan (daily by default) ignores that mark and traverses every returned
thread/reply page. All pages visit YouTube's `published`, `heldForReview` and
`likelySpam` views. Cursor advancement, normalized upserts, AI enqueue and outbox events
commit in one transaction. The worker reserves quota before every provider page.

## Trade-offs

- New top-level comments normally arrive within the short poll interval.
- A reply on an old thread or an old provider-state change may appear only after the
  next full pass; UI freshness must communicate that bound.
- Large channels consume material quota during full passes, so administrators must be
  able to lengthen the interval and observe quota snapshots.
- Provider deletions that the listing APIs no longer return cannot always be inferred;
  retention cleanup and operator reconciliation remain separate work.
- Browser automation and undocumented APIs remain prohibited.
