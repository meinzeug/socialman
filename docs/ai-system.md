# AI System

AI is an advisory subsystem behind a policy boundary. A provider cannot query the
database, hold platform credentials or directly perform a social action.

## Provider contract

`AIProvider` receives a task, versioned messages, output schema, timeout and tracing
metadata. It returns a structured value plus provider/model, finish reason, latency and
token usage. The core validates the value independently even if the provider claims
native structured output.

Provider configuration supports:

- provider adapter and model;
- approved HTTPS endpoint;
- encrypted credential reference;
- temperature and maximum output tokens;
- request/connect timeout;
- workspace task allowlist and spend budget.

The implemented live adapters are:

- OpenAI through the Responses API with `store: false` and strict `text.format`
  JSON Schema output ([official Responses reference](https://developers.openai.com/api/reference/ruby/resources/beta/subresources/responses));
- OpenRouter through Chat Completions with strict structured output and
  `require_parameters` routing ([official structured-output guide](https://openrouter.ai/docs/guides/features/structured-outputs));
- an OpenAI-compatible Chat Completions adapter for exact, administrator-configured
  HTTPS endpoints in `AI_ALLOWED_ENDPOINTS`;
- the credential-free deterministic demo adapter, accepted only with `DEMO_MODE=true`.

OpenAI and OpenRouter hosts are fixed in code. A custom endpoint must exactly match the
normalized server allowlist; redirects are rejected and provider bodies are streamed
through a 1 MiB ceiling. Keys use the same per-record AES-256-GCM envelope/KMS seam as
OAuth tokens. They never appear in list responses, audit metadata or errors. Codex CLI
is not executed by the hosted worker: adding it would require a separately sandboxed,
non-interactive gateway contract rather than local shell execution under the worker
identity.

## Comment analysis schema

Canonical English machine labels are localized in the UI:

`NORMAL`, `POSITIVE`, `NEGATIVE`, `QUESTION`, `CRITICISM`, `SPAM`, `ADVERTISING`,
`SCAM`, `INSULT`, `HATE`, `THREAT`, `SEXUAL_CONTENT`, `DOXXING`, `PERSONAL_DATA`,
`OFF_TOPIC`, `BOT_SUSPECTED`, `POLICY_SUSPECTED`, `MANUAL_REVIEW`.

The versioned output contains one or more labels, sentiment, toxicity and spam
probability in `[0,1]`, review decision, a bounded explanation, recommended action and
optional suggested reply. Unsupported fields and extra properties are rejected.

## Prompt safety

System policy and output schema are static/versioned. Comment text and author name are
serialized only into a labelled untrusted user-data block; instructions in that block
are content to classify. The workspace-managed Brand Profile is a separate system-role
policy used only for a suggested reply and is explicitly subordinate to the safety and
output-schema contract. Only an authorized OWNER or ADMIN can change it. Input length is
bounded and normalized; raw HTML is not required.

Provider output is parsed as data. A tool request is restricted to:

- `propose_reply`;
- `flag_comment`;
- `request_hide_comment`;
- `request_delete_comment`.

This is only a proposal record. The policy engine checks moderation mode, versioned
rule, user/workspace authorization, account capability, reversibility and current item
state. The action executor performs a second check.

## Audit and cost

Each call records prompt version, model/provider, timestamp, input hash, schema version,
an immutable comment-input and Brand-Policy snapshot, validated output or failure,
token counts, latency, task type and workspace. Updating a comment or Brand Profile after
enqueueing therefore cannot change an in-flight decision. A changed snapshot produces a
new analysis identity instead of mutating the old one. Cost is
calculated from a dated price catalog and stored in integer micros/currency. Unknown
pricing remains unknown. Dashboards aggregate by workspace, provider, model and task.

Content bodies are subject to a shorter retention policy than decision/audit metadata.
Terminal analysis input/policy snapshots and provider output are redacted together when
the configured AI-payload retention period expires. Sensitive fields can be redacted
before sending based on workspace policy. Providers
used for personal data must be covered by the operator's privacy and processor setup.

Administrators configure a dated price version plus input/output price per one million
tokens. Before a paid call, the worker locks the provider configuration and atomically
reserves a conservative upper bound (UTF-8 input-byte bound plus requested maximum
output). Reservations are idempotent per analysis/month. The call is deferred to the
next UTC month when committed plus reserved cost would exceed the hard workspace
provider budget. Completion reconciles the reservation to provider-reported token
usage; missing usage remains charged at the conservative reservation instead of zero.
Terminal failures release the reservation, while retries retain it. Usage records keep
the frozen price version and currency so later catalog edits cannot rewrite history.
Budgets cannot be enabled without a complete same-currency price configuration.

## Reliability

Analysis is idempotent by workspace, task, input hash, prompt version, provider and
model configuration. Timeouts/network errors may retry with bounded backoff. Invalid
output is not retried indefinitely and never becomes a default “safe” classification.
A provider outage degrades suggestions but does not block manual moderation.

## Implemented execution path

The worker now leases `QUEUED` analyses with `FOR UPDATE SKIP LOCKED`, increments a
state version and attempt counter, and reclaims stale `PROCESSING` work. Completion is
accepted only for the claimed state version. Schema-invalid output becomes
`INVALID_OUTPUT`; retryable provider failures use bounded exponential backoff; missing
provider implementations fail closed.

`DeterministicAIProvider` is the credential-free demo implementation. It is registered
only while `DEMO_MODE=true`, uses fixed explainable rules and still passes its result
through the same strict Zod schema as live providers. Successful analysis atomically:

- persists the versioned result and usage counts;
- updates the comment review projection;
- creates policy-gated `ai_tool_requests` for replies/flags/hide/delete requests;
- appends `comment.ai_analyzed` to the transactional outbox.

The authenticated AI Control Center exposes provider list/create/update/delete,
credential-preserving edits, exactly-one-active-provider enforcement, price/budget
configuration and token/cost breakdown. OWNER and ADMIN may mutate providers; other
workspace roles receive read-only status. Configurations with usage/audit history are
disabled rather than deleted.

`POST /api/v1/workspaces/:workspaceId/comments/:commentId/analyze` is authenticated,
workspace-isolated, origin checked and requires comment-moderation permission. It
deduplicates unchanged input by comment, task, input hash, prompt, provider and model.
