# ADR 0011: Request-nonce CSP over static rendering

- Status: accepted
- Date: 2026-08-19

## Problem

The authenticated operations UI handles attacker-controlled comments and account data.
A static Next.js build cannot attach a fresh nonce to framework/inline hydration scripts;
allowing all inline script weakens the principal browser XSS boundary.

## Options

1. retain static rendering and allow `unsafe-inline` scripts;
2. use experimental webpack-only Subresource Integrity;
3. use the supported Next.js 16 Proxy nonce flow and dynamic rendering.

## Decision

Use `src/proxy.ts` to generate a cryptographically unpredictable nonce for every page
request, put the nonce policy on the request and response, and force dynamic rendering
from the root layout. Production uses `strict-dynamic` without `unsafe-inline` or
`unsafe-eval`. The only dynamic inline style was replaced with SVG attributes.

This follows the official
[Next.js CSP guide](https://nextjs.org/docs/app/guides/content-security-policy).

## Consequences

Framework/page scripts receive the nonce automatically and browser connections are
limited to explicit API/media origins. Personalized HTML cannot be statically generated
or cached indiscriminately, so the web service consumes more runtime capacity. The
experimental webpack-only SRI path is rejected while the project uses Turbopack.
