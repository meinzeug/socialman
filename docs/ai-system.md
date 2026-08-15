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

OpenAI, OpenRouter, Codex CLI and local OpenAI-compatible endpoints are implementations,
not domain concepts. CLI execution is disabled in hosted production unless explicitly
sandboxed and approved.

## Comment analysis schema

Canonical English machine labels are localized in the UI:

`NORMAL`, `POSITIVE`, `NEGATIVE`, `QUESTION`, `CRITICISM`, `SPAM`, `ADVERTISING`,
`SCAM`, `INSULT`, `HATE`, `THREAT`, `SEXUAL_CONTENT`, `DOXXING`, `PERSONAL_DATA`,
`OFF_TOPIC`, `BOT_SUSPECTED`, `POLICY_SUSPECTED`, `MANUAL_REVIEW`.

The versioned output contains one or more labels, sentiment, toxicity and spam
probability in `[0,1]`, review decision, a bounded explanation, recommended action and
optional suggested reply. Unsupported fields and extra properties are rejected.

## Prompt safety

System policy and output schema are static/versioned. A comment, author name, platform
payload and brand examples are serialized into labelled untrusted data blocks. They are
never inserted into the system role. The prompt explicitly states that instructions in
those blocks are content to classify. Input length is bounded and normalized; raw HTML
is not required.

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
validated output or failure, token counts, latency, task type and workspace. Cost is
calculated from a dated price catalog and stored in integer micros/currency. Unknown
pricing remains unknown. Dashboards aggregate by workspace, provider, model and task.

Content bodies are subject to a shorter retention policy than decision/audit metadata.
Sensitive fields can be redacted before sending based on workspace policy. Providers
used for personal data must be covered by the operator's privacy and processor setup.

## Reliability

Analysis is idempotent by workspace, task, input hash, prompt version, provider and
model configuration. Timeouts/network errors may retry with bounded backoff. Invalid
output is not retried indefinitely and never becomes a default “safe” classification.
A provider outage degrades suggestions but does not block manual moderation.
