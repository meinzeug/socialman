# Observability

Social MAN combines structured logs, correlation IDs, health/readiness probes, durable
worker heartbeats, tenant-safe operational projections and Prometheus metrics. Provider
failures degrade an account or queue; they do not make the synchronous API process
unhealthy.

## Correlation and logs

The API accepts only bounded safe `X-Request-Id` and `X-Correlation-Id` values and
generates replacements otherwise. IDs are carried into transactional outbox events,
publishing jobs, attempts and adapter calls. JSON logs use route templates and safe
error categories. Authorization/cookie headers, tokens, passwords, signatures, signed
URLs and content bodies are redacted.

Production log routing must preserve JSON, timestamp, service/image version and instance
identity. Access to logs is privileged because IDs and timing are still operational
metadata. Retention follows the workspace/global policies documented in the privacy
inventory.

## Prometheus endpoint

`/metrics` is absent by default. Enable it only on a private ingress:

```env
METRICS_ENABLED=true
METRICS_BEARER_TOKEN=<at-least-48-random-production-characters>
```

The endpoint requires an exact `Authorization: Bearer ...` value compared in constant
time, returns `401` otherwise and never places the token in a response/log field. Use a
scraper-side token file or secret reference rather than writing the value into a
Prometheus configuration repository. TLS and network policy remain mandatory; bearer
authentication is defense in depth.

Implemented per-instance metrics:

- `social_man_http_requests_total` by HTTP method, registered route template and status;
- `social_man_http_request_duration_seconds` bounded histogram with the same labels;
- `social_man_http_requests_in_flight`;
- process start/uptime, resident/heap memory and user/system CPU counters.

No workspace, user, account, content, comment, request or provider identifier is ever a
metric label. This bounds cardinality and prevents cross-tenant metadata disclosure.
Queue age, dead letters, provider quota pressure, credential expiry and media state are
already available through tenant-safe database projections/System UI; a production
collector can export aggregate versions without changing domain tables.

Example scrape fragment (token provisioned outside the file):

```yaml
scrape_configs:
  - job_name: social-man-api
    scheme: https
    metrics_path: /metrics
    bearer_token_file: /run/secrets/social-man-metrics-token
    static_configs:
      - targets: [api.internal.example:443]
```

## Distributed tracing

The production server images include the official Node.js OpenTelemetry zero-code
instrumentation. It remains disabled unless the deployment sets:

```text
OTEL_NODE_OPTIONS=--require @opentelemetry/auto-instrumentations-node/register
OTEL_EXPORTER_OTLP_ENDPOINT=https://collector.internal.example
OTEL_EXPORTER_OTLP_HEADERS=<secret-manager injection>
```

Compose assigns distinct `social-man-api`, `social-man-worker` and
`social-man-webhook` service names. The default allowlist instruments HTTP, Fastify,
PostgreSQL, ioredis, DNS and network calls; filesystem and cloud-detector instrumentation
are not enabled. OTLP metrics/log export stays off because metrics use the authenticated
Prometheus endpoint and application logs remain structured stdout. Production keeps W3C
Trace Context propagation, sends OTLP through private TLS and controls sampling through
standard SDK/collector configuration.

Correlation/causation fields remain the stable propagation contract across durable API,
outbox, worker and adapter boundaries. Allowed span attributes are service, operation,
route template, platform, safe error category and attempt. Raw content, provider
payloads, URLs, query strings, cookies, credentials and tenant/account identifiers are
prohibited. `OTEL_RESOURCE_ATTRIBUTES` is restricted to deployment metadata such as
environment, region and release digest. Collector credentials belong in the platform
secret manager, never `.env`, images or repository manifests. Sampling and exporter
failure must never block requests or publishing.

## Initial alerts and SLO inputs

- API availability and latency from `/health`, `/ready` and HTTP histograms;
- critical readiness dependency down for two consecutive windows;
- worker heartbeat stale or oldest runnable queue item above the service objective;
- dead-letter/error-category increase, ambiguous provider mutations separately;
- OAuth expiry/revocation and provider quota pressure;
- media quarantine/rejection backlog and storage failure;
- backup age, receipt-ledger age and restore-drill failure;
- AI budget rejection/cost anomaly and moderation backlog.

Thresholds depend on deployment traffic and provider quotas. They must be baselined in a
staging soak test rather than embedded as arbitrary product constants.
