# Internal API Design

The API is JSON over HTTPS under `/api/v1`. Browser authentication uses a secure
server-managed session. The server derives workspace membership; a client-supplied
workspace ID is always treated as a resource selector and authorized.

## Conventions

- UUID IDs and RFC 3339 instants; IANA timezone fields where user wall time matters.
- `Idempotency-Key` required for publishing and external moderation/reply mutations.
- Cursor pagination: `?limit=50&after=<opaque>`, with a maximum of 100.
- Mutations use optimistic `version`/`If-Match` where concurrent editing matters.
- `202 Accepted` for queued work, with a status resource URL.
- Every response includes `X-Request-Id`; provider secrets/raw errors never appear.

## Browser authentication

- `POST /api/v1/auth/login` accepts email/password only from the exact configured app
  origin and is throttled independently from the global API budget.
- `GET /api/v1/auth/session` resolves the opaque cookie and returns the current user plus
  active workspace memberships/roles from PostgreSQL.
- `POST /api/v1/auth/logout` requires the same origin, revokes the server-side session,
  appends an authentication event and clears the cookie.

The session token is never returned in JSON or stored in plaintext. Production uses the
`__Host-socialman_session` cookie with `Secure`, `HttpOnly`, `SameSite=Lax` and path `/`.
All authentication responses use `Cache-Control: no-store`. Future protected mutation
routes must perform the same origin check, resolve the session, authorize the selected
workspace/permission and only then set transaction-local RLS context.

Error shape:

```json
{
  "error": {
    "code": "RATE_LIMIT",
    "message": "Das Plattformlimit ist erreicht; der Auftrag wurde verschoben.",
    "requestId": "req_...",
    "retryable": true,
    "retryAt": "2026-08-15T18:05:00Z"
  }
}
```

## Resources

| Route | Representative operations |
| --- | --- |
| `/auth` | login, current session/workspaces, logout |
| `/accounts` | list, OAuth begin/callback, reauthorize, disconnect, capabilities/health |
| `/media` | create upload session, complete, status, variants |
| `/content` | create/update draft, variants, validate, archive |
| `/publishing` | request, target status, cancel eligible target, manual retry |
| `/comments` | search/filter/list, thread, reply, bulk preview/request |
| `/moderation` | queue, rule CRUD/version, approve/reject/action/undo |
| `/analytics` | metric definitions, account/post series, freshness |
| `/ai` | provider config, analysis request/status, usage/cost |
| `/settings` | workspace, brands, members, feature flags, retention |
| `/events` | authenticated workspace SSE |

## Example publishing request

```http
POST /api/v1/publishing
Idempotency-Key: publish-request-0198...
Content-Type: application/json
```

```json
{
  "contentItemId": "0198...",
  "targets": [
    {
      "socialAccountId": "0198...",
      "contentVariantId": "0198...",
      "scheduledAt": "2026-08-17T16:00:00Z",
      "requestedTimezone": "Europe/Berlin"
    }
  ]
}
```

Response:

```json
{
  "data": {
    "publishingJobId": "0198...",
    "status": "QUEUED",
    "targets": [{ "id": "0198...", "status": "QUEUED" }]
  }
}
```

## Capability response

Account endpoints return a complete map. Controls use `available`, not just declared
status:

```json
{
  "COMMENTS_HIDE": {
    "status": "RESTRICTED",
    "available": false,
    "missingScopes": ["instagram_business_manage_comments"],
    "reason": "Reauthorization required",
    "verifiedAt": "2026-08-15T14:00:00Z"
  }
}
```

## Bulk moderation

`POST /comments/actions/preview` computes supported/authorized outcomes per item. The
confirmed request references the signed/expiring preview token and an idempotency key.
The result is `207 Multi-Status` only when execution genuinely has mixed outcomes; every
item carries its own status/error.

## Realtime

`GET /api/v1/events` is SSE, workspace/session authorized and resumable using
`Last-Event-ID`. Payloads contain resource IDs and projection hints, not secrets or full
comment bodies. Clients fetch current resources after a gap or retention expiry.
