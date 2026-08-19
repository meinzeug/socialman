# Operations and Recovery

This runbook defines the minimum production procedure for Social MAN. Exact recovery
point and recovery time objectives are deployment decisions; they must be recorded and
tested before launch. A suggested starting point is a 15-minute database RPO and a
four-hour RTO.

## Backup model

Production uses three independent protection layers:

1. managed PostgreSQL point-in-time recovery with cross-zone replicas;
2. encrypted, immutable logical dumps for provider-independent recovery;
3. versioning, object lock and cross-region replication for the private media bucket.

The logical dump format is PostgreSQL custom format, validated with `pg_restore --list`
and then encrypted with AES-256-GCM. The encryption key is loaded from a mode-`0600`
file or injected secret, is never written into an artifact, and must decode to exactly
32 bytes. Every manifest records the encryption key version, plaintext/encrypted size
and SHA-256 evidence. A modified artifact fails authentication before any plaintext is
accepted.

Workspace deletion receipts deliberately survive tenant deletion. Export them after
every database backup and at least every 15 minutes to a separate immutable location.
On restore, use the newest receipt ledger, including ledgers created after the selected
database backup. This prevents an old backup from resurrecting a deleted workspace.

Example backup job:

```bash
umask 077
export DATABASE_MIGRATION_URL='postgresql://backup-role@database/socialman'
export BACKUP_OUTPUT_DIR='/var/lib/social-man/backup-staging'
export BACKUP_ENCRYPTION_KEY_FILE='/run/secrets/social-man-backup-key'
export BACKUP_KEY_VERSION='prod-backup-2026-q3'
npm run backup:database
npm run backup:deletion-receipts
```

Upload the resulting encrypted files and manifest over a private endpoint, verify the
remote checksums, then remove the staging files. The backup role needs only the
documented read/lock permissions; never use an application runtime credential. Keep
the key in KMS/HSM-backed secret storage. Retain old key versions until every artifact
encrypted with them has expired.

## Restore drill

The supplied restore command intentionally refuses a database whose resolved name does
not contain `restore`, `drill`, or `test`. Production recovery therefore always restores
into a new isolated database; traffic is promoted only after validation. It never
overwrites the active production database.

```bash
export RESTORE_DATABASE_URL='postgresql://restore-owner@database/socialman_restore_drill'
export BACKUP_FILE='/secure/socialman-socialman-20260819T020000Z.dump.enc'
export BACKUP_MANIFEST='/secure/socialman-socialman-20260819T020000Z.manifest.json'
export DELETION_RECEIPTS_FILE='/secure/socialman-deletion-receipts-20260819T021500Z.csv.enc'
export BACKUP_ENCRYPTION_KEY_FILE='/run/secrets/social-man-backup-key'
export SOCIAL_MAN_RESTORE_CONFIRMATION='RESTORE INTO socialman_restore_drill'
npm run restore:drill
```

The command authenticates and decrypts both artifacts into a private temporary
directory, checks manifest size/hashes, validates the dump, restores in one transaction,
re-deletes every workspace found in the external receipt ledger and imports the receipts.
Its cleanup trap removes decrypted files on success and failure.

Before promotion:

- compare migration, workspace, account, comment and publishing-target counts;
- run application integrity queries and `npm test` against the restored database;
- verify no workspace listed in the deletion ledger exists;
- verify a random sample of media hashes against replicated object storage;
- rotate runtime credentials for the recovered environment;
- start workers paused, inspect pending provider mutations, then resume deliberately;
- record operator, artifacts, key version, duration and evidence in the incident log.

Run this drill monthly and after schema, encryption or retention changes. CI performs a
fresh encrypted backup/restore and count comparison on every change.

## Release and rollback

Every pull request must pass formatting, lint, type checks, unit/integration tests,
schema validation, production build, dependency audit, all container builds, container
vulnerability scans, CodeQL extended/security-and-quality analysis, CycloneDX SBOM
generation for every runtime image and the recovery drill. Actions are pinned to
immutable commit SHAs. Dependabot proposes npm, container-base and action updates;
updates receive the same gates.

Release order is migration job, API/webhook, workers, then web. Migrations follow
expand-and-contract: a rollback returns application images to the previous digest but
does not reverse destructive database changes. Pause and drain publishing workers
before an incompatible adapter or checkpoint change. Record image digests, migration
set and capability-document revision for every release.
Registry publication must address images by manifest digest, attach the CI SBOM and sign
the digest through the deployment's OIDC/cosign policy. CI-local image IDs are not
misrepresented as portable registry digests.

## Incident runbooks

### Provider outage or quota exhaustion

1. Confirm provider/account scope in System health and structured logs.
2. Keep completed targets intact; do not retry an ambiguous provider mutation.
3. Allow explicit rate-limit windows to move queued work to `WAITING_RATE_LIMIT`.
4. Pause only the affected adapter/account queue when provider errors are systemic.
5. Reconcile upstream state before manually retrying `FAILED` targets.

### OAuth compromise

1. Disable the affected account or integration feature flag.
2. Revoke the credential through the official provider endpoint and provider console.
3. Destroy the local envelope, rotate the provider app secret if applicable and inspect
   audit events without copying tokens into the incident record.
4. Reauthorize with minimum scopes and review all mutations since the suspected time.

### Encryption-key compromise

1. Generate a new 32-byte key in KMS/secret storage and deploy it as
   `TOKEN_ENCRYPTION_KEY` with a new `TOKEN_ENCRYPTION_KEY_VERSION`; move earlier keys
   into the secret-manager-injected `TOKEN_DECRYPTION_KEYS` JSON object.
2. Restart webhook, worker and API together. Verify new OAuth/AI envelopes carry the new
   version and that historical credentials, in-flight publishing checkpoints and
   retained webhook evidence still decrypt. OAuth refresh and explicit AI credential
   replacement re-envelope long-lived values with the active version.
3. Reauthorize provider accounts and replace AI credentials if a historical key was
   actually exposed; key re-wrapping alone cannot revoke copied provider secrets.
4. Keep a quarantined decrypt-only copy only for the longest unexpired transient/retention
   window and encrypted backups, or create and verify
   replacement backups before destroying it.
5. Inspect logs and database access evidence; credential ciphertext alone is not proof
   that plaintext remained safe.

### Queue backlog or dead-letter work

1. Inspect worker heartbeat, queue age, error category, account quota and provider state.
2. Correct the cause before replay. Scale workers only when the downstream provider and
   database budgets allow it.
3. Replay bounded batches using the original idempotency key. Publishing targets with an
   ambiguous upstream mutation require reconciliation, not blind replay.

### Suspected cross-tenant access

1. Disable affected sessions and take a transaction-consistent forensic snapshot.
2. Preserve audit/correlation IDs and ingress logs under legal retention.
3. Validate API role, RLS policies and resource workspace ownership.
4. Treat confirmed exposure as a privacy incident and follow notification obligations.

## Routine alerts

Alert on readiness failures, stale worker heartbeats, oldest queue age, repeated dead
letters, provider/quota pressure, OAuth expiry, storage failures, backup age, restore
drill failure, deletion backlog and AI budget rejection. Platform/API degradation does
not make the synchronous API process unhealthy; alerts must retain the failing account
and correlation identifiers without content or secrets.

Prometheus scrape configuration, safe label policy and the initial alert/SLO inputs are
specified in [observability.md](observability.md). Exporter/scraper outages must alert
independently and must never block API requests or publishing workers.
