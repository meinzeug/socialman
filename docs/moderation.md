# Moderation

## Decision pipeline

```text
comment → deterministic rules → optional AI analysis → policy decision
        → human queue or approved automatic request → action executor
        → platform adapter → audit/result/optional undo
```

AI and rules propose. Only the policy engine authorizes. Only the executor calls an
adapter, after rechecking current user/resource permission, account health, effective
capability and idempotency.

## Modes

| Mode | Analysis | Suggestions | Automatic external action |
| --- | --- | --- | --- |
| `ASSIST` | yes | informational | never |
| `SUGGEST` | yes | human queue | never without confirmation |
| `RULES_AI` | yes | yes | only a matching versioned explicit rule and opt-in |
| `AUTOMATIC` | yes | yes | optional action allowlist and workspace/account opt-in |

Automatic deletion starts disabled globally. Irreversible operations require stronger
policy than reversible hide. Allowlisted authors and manual locks override automation.

## Rules

Rules are versioned expression trees supporting `all`, `any` and `not` over bounded
predicates: keyword/URL match, account/brand, author allow/deny list, classification,
score threshold, language and interaction age/type. Arbitrary scripts/regex with unsafe
backtracking and outbound HTTP are not allowed.

Every evaluation records rule ID/version, normalized inputs, result and time. Editing a
rule creates a version; it does not change history.

## Human queue

Queue items show original comment, platform/account/post, provider status, AI labels and
confidence, reason, matching rules and exact supported operations. The moderator can
ignore, edit/submit a reply, hide/unhide, delete or block only where separately supported.
Bulk operations provide a per-item preview and confirmation for destructive actions.

## Audit and reversibility

An action record includes actor type/user, original text hash/snapshot, AI provider/model/
prompt/confidence, rule version, capability snapshot, idempotency key, provider request
ID/result and timestamps. Undo creates another linked action. “Reversible” is true only
when the platform exposes and the adapter implements the inverse operation.

## Implemented execution path

Human decisions for external actions are stored as `APPROVED`, never executed inside
the HTTP request. The moderation worker leases reply/hide/unhide/delete actions,
rechecks that an adapter exposes comment mutations, supplies an idempotency key and
uses a bounded provider deadline. Retryable failures return to `APPROVED` with a due
time; terminal failures become `FAILED`; stale worker completions are rejected through
optimistic state versions.

Successful completion atomically updates the normalized comment state, stores a
redacted provider result and reversibility flag, writes a system audit record and emits
`moderation.completed` through the outbox. The original human request remains a
separate audit entry. The Inbox exposes reply controls only where the account reports
`COMMENTS_REPLY`, and reply text is validated server-side before it is queued.
