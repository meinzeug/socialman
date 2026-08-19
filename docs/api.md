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

`GET /metrics` is an operational endpoint outside `/api/v1`. It is absent unless
explicitly enabled and requires its own constant-time-checked bearer token. Labels use
registered route templates and never tenant/content identifiers. See
[observability.md](observability.md).

## Browser authentication

- `POST /api/v1/auth/login` accepts email/password only from the exact configured app
  origin and is throttled independently from the global API budget.
- `GET /api/v1/auth/session` resolves the opaque cookie and returns the current user plus
  active workspace memberships/roles from PostgreSQL.
- `POST /api/v1/auth/logout` requires the same origin, revokes the server-side session,
  appends an authentication event and clears the cookie.

The session token is never returned in JSON or stored in plaintext. Production uses the
`__Host-socialman_session` cookie with `Secure`, `HttpOnly`, `SameSite=Lax` and path `/`.
All authentication responses use `Cache-Control: no-store`. Protected mutation routes
perform the same origin check, resolve the session, authorize the selected workspace
permission and only then set transaction-local RLS context.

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

Implemented endpoints in the current vertical slice:

| Method   | Route                                                                | Permission / behavior                                                                                    |
| -------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/v1/workspaces/:workspaceId/dashboard`                          | `WORKSPACE_READ`; counters and recent target states                                                      |
| `GET`    | `/api/v1/workspaces/:workspaceId/brands`                             | `WORKSPACE_READ`                                                                                         |
| `POST`   | `/api/v1/workspaces/:workspaceId/brands`                             | exact-origin + `AI_MANAGE`; creates a Brand Voice and audit record                                       |
| `PUT`    | `/api/v1/workspaces/:workspaceId/brands/:brandId`                    | exact-origin + `AI_MANAGE`; replaces validated voice policy and audits                                   |
| `DELETE` | `/api/v1/workspaces/:workspaceId/brands/:brandId`                    | exact-origin + `AI_MANAGE`; only when no account/content/rule references it                               |
| `GET`    | `/api/v1/workspaces/:workspaceId/accounts`                           | `WORKSPACE_READ`; account capabilities                                                                   |
| `GET`    | `/api/v1/workspaces/:workspaceId/oauth/providers`                    | `WORKSPACE_READ`; only configured live providers and requested scopes                                    |
| `POST`   | `/api/v1/workspaces/:workspaceId/accounts/connect`                   | exact-origin + `ACCOUNTS_MANAGE`; creates short-lived OAuth state and returns provider authorization URL |
| `GET`    | `/api/v1/oauth/:platform/callback`                                   | authenticated one-time callback; binds user/workspace/platform and redirects to the account center       |
| `DELETE` | `/api/v1/workspaces/:workspaceId/accounts/:accountId`                | exact-origin + `ACCOUNTS_MANAGE`; provider revoke where supported, credential destruction and audit      |
| `GET`    | `/api/v1/workspaces/:workspaceId/content`                            | `CONTENT_READ`; bounded newest-first list                                                                |
| `POST`   | `/api/v1/workspaces/:workspaceId/content`                            | `CONTENT_WRITE`; master, variants and outbox event                                                       |
| `PATCH`  | `/api/v1/workspaces/:workspaceId/content/:contentId`                 | `CONTENT_WRITE`; atomic optimistic master plus per-variant versions                                      |
| `POST`   | `/api/v1/workspaces/:workspaceId/content/:contentId/publish`         | `CONTENT_PUBLISH`; required idempotency key, capability validation, paired future instant/IANA zone       |
| `GET`    | `/api/v1/workspaces/:workspaceId/publishing`                         | `CONTENT_READ`; bounded newest-first jobs with target-level attempts and safe errors                       |
| `GET`    | `/api/v1/workspaces/:workspaceId/publishing/:publishingJobId`        | `CONTENT_READ`; target-level status/errors                                                               |
| `POST`   | `/api/v1/workspaces/:workspaceId/publishing/:jobId/targets/:targetId/retry` | exact-origin + `CONTENT_PUBLISH`; idempotent one-attempt extension for terminal `FAILED` targets     |
| `POST`   | `/api/v1/workspaces/:workspaceId/publishing/:jobId/targets/:targetId/cancel` | exact-origin + `CONTENT_PUBLISH`; idempotent cancellation only before provider dispatch              |
| `GET`    | `/api/v1/workspaces/:workspaceId/comments`                           | `COMMENTS_READ`; search/platform/review/unanswered filters                                               |
| `POST`   | `/api/v1/workspaces/:workspaceId/comments/:commentId/analyze`        | `COMMENTS_MODERATE`; deduplicated schema-validated AI job                                                |
| `POST`   | `/api/v1/workspaces/:workspaceId/comments/:commentId/moderation`     | `COMMENTS_MODERATE`; required idempotency key, capability check, audit and queue intent                   |
| `POST`   | `/api/v1/workspaces/:workspaceId/comments/bulk/preview`              | `COMMENTS_MODERATE`; expiring per-item capability preview, raw token is never persisted                   |
| `POST`   | `/api/v1/workspaces/:workspaceId/comments/bulk/execute`              | `COMMENTS_MODERATE`; confirmed idempotent execution with per-item result/`207` for partial outcome        |
| `POST`   | `/api/v1/workspaces/:workspaceId/media/uploads`                      | `MEDIA_WRITE`; exact-size direct S3 upload signature                                                     |
| `POST`   | `/api/v1/workspaces/:workspaceId/media/:mediaAssetId/complete`       | `MEDIA_WRITE`; object metadata validation and quarantine                                                 |
| `GET`    | `/api/v1/workspaces/:workspaceId/media`                              | `WORKSPACE_READ`; bounded asset list                                                                     |
| `GET`    | `/api/v1/workspaces/:workspaceId/media/:mediaAssetId`                | `WORKSPACE_READ`; inspection status/result                                                               |
| `GET`    | `/api/v1/workspaces/:workspaceId/calendar`                           | `CONTENT_READ`; bounded ISO date range and target states                                                 |
| `GET`    | `/api/v1/workspaces/:workspaceId/analytics`                          | `ANALYTICS_READ`; latest raw subjects grouped only by provider metric definition                         |
| `GET`    | `/api/v1/workspaces/:workspaceId/ai/usage`                           | `WORKSPACE_READ`; provider/model/task token and priced-cost ledger                                       |
| `GET`    | `/api/v1/workspaces/:workspaceId/ai/providers`                       | `WORKSPACE_READ`; secret-free provider/model/price/budget status                                         |
| `POST`   | `/api/v1/workspaces/:workspaceId/ai/providers`                       | exact-origin + `AI_MANAGE`; allowlisted endpoint and encrypted key                                       |
| `PUT`    | `/api/v1/workspaces/:workspaceId/ai/providers/:providerConfigId`     | exact-origin + `AI_MANAGE`; credential-preserving replacement and single-active switch                   |
| `DELETE` | `/api/v1/workspaces/:workspaceId/ai/providers/:providerConfigId`     | exact-origin + `AI_MANAGE`; only unused, disabled configurations                                         |
| `GET`    | `/api/v1/workspaces/:workspaceId/notifications`                      | `WORKSPACE_READ`; bounded status filter                                                                  |
| `PATCH`  | `/api/v1/workspaces/:workspaceId/notifications/:notificationId/read` | exact-origin mutation plus audit entry                                                                   |
| `GET`    | `/api/v1/workspaces/:workspaceId/audit`                              | `WORKSPACE_READ`; newest append-only actions                                                             |
| `GET`    | `/api/v1/workspaces/:workspaceId/search`                             | `WORKSPACE_READ`; parameterized cross-domain search                                                      |
| `GET`    | `/api/v1/workspaces/:workspaceId/system`                             | `WORKSPACE_READ`; queue/media/rate-limit operational projection                                          |
| `GET`    | `/api/v1/workspaces/:workspaceId/automation/rules`                   | `WORKSPACE_READ`; versioned scoped rules and match counts                                                |
| `POST`   | `/api/v1/workspaces/:workspaceId/automation/rules`                   | `AUTOMATIONS_MANAGE`; bounded typed condition tree and explicit auto consent                             |
| `PATCH`  | `/api/v1/workspaces/:workspaceId/automation/rules/:ruleId`           | `AUTOMATIONS_MANAGE`; optimistic enable/disable mutation                                                 |
| `GET`    | `/api/v1/workspaces/:workspaceId/privacy`                            | `WORKSPACE_READ`; policy, recent exports and deletion state                                              |
| `PATCH`  | `/api/v1/workspaces/:workspaceId/privacy/retention`                  | exact-origin + `WORKSPACE_MANAGE`; bounded retention values                                              |
| `POST`   | `/api/v1/workspaces/:workspaceId/privacy/exports`                    | exact-origin + `WORKSPACE_MANAGE`; one active export, `202`                                              |
| `GET`    | `/api/v1/workspaces/:workspaceId/privacy/exports/:exportId/download` | `WORKSPACE_READ`; private URL valid for at most five minutes                                             |
| `POST`   | `/api/v1/workspaces/:workspaceId/privacy/deletion`                   | exact-origin + OWNER-only `WORKSPACE_DELETE`; exact slug, seven-day grace, `202`                         |
| `DELETE` | `/api/v1/workspaces/:workspaceId/privacy/deletion`                   | exact-origin + OWNER-only cancellation before active deletion                                            |

The broader target resource surface remains:

| Route         | Representative operations                                                |
| ------------- | ------------------------------------------------------------------------ |
| `/auth`       | login, current session/workspaces, logout                                |
| `/accounts`   | list, OAuth begin/callback, reauthorize, disconnect, capabilities/health |
| `/media`      | create upload session, complete, status, variants                        |
| `/content`    | create/update draft, variants, validate, archive                         |
| `/publishing` | request, target status, cancel eligible target, manual retry             |
| `/comments`   | search/filter/list, thread, reply, bulk preview/request                  |
| `/moderation` | queue, rule CRUD/version, approve/reject/action/undo                     |
| `/analytics`  | metric definitions, account/post series, freshness                       |
| `/ai`         | provider config, analysis request/status, usage/cost                     |
| `/settings`   | workspace, brands, members, feature flags, retention                     |
| `/events`     | authenticated workspace SSE                                              |

Provider callbacks are deliberately not part of the session API. The separately
deployed `apps/webhook` process exposes:

| Method | Route                      | Behavior                                                                      |
| ------ | -------------------------- | ----------------------------------------------------------------------------- |
| `GET`  | `/webhooks/meta/:platform` | Meta subscription challenge; constant-time verify-token comparison            |
| `POST` | `/webhooks/meta/:platform` | size-limited raw body, HMAC verification, encrypted tenant fan-out and dedupe |
| `GET`  | `/health`, `/ready`        | liveness and webhook-database readiness                                       |

`:platform` is restricted to `facebook` or `instagram`. Callback failures never expose
signature or account lookup details, and the process has no session/OAuth credentials.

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

`GET /api/v1/workspaces/:workspaceId/events/stream` is SSE, workspace/session
authorized and resumable using `Last-Event-ID`. Payloads contain resource IDs and
projection hints, not secrets or full comment bodies. `GET
/api/v1/workspaces/:workspaceId/events?after=<eventId>` is the authenticated polling
fallback and returns `{events, cursor, resetRequired}`. A missing/expired cursor causes
an explicit reset so clients reload current projections.

The stream sends heartbeats, disables proxy buffering, applies bounded write
backpressure and rotates long-lived connections. Browser credentials are accepted only
for the configured application origin.

Privacy endpoints always use `Cache-Control: no-store`. Export requests are limited to
three per hour and never return an object key. A scheduled deletion centrally denies
every permission except `WORKSPACE_READ` and `WORKSPACE_DELETE`, so adding a future
mutation route cannot accidentally bypass the freeze. Full lifecycle semantics are in
[privacy.md](privacy.md).
