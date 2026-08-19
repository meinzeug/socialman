#!/usr/bin/env bash
set -Eeuo pipefail

: "${RESTORE_DATABASE_URL:?RESTORE_DATABASE_URL is required}"
: "${BACKUP_FILE:?BACKUP_FILE is required}"
: "${BACKUP_MANIFEST:?BACKUP_MANIFEST is required}"
: "${DELETION_RECEIPTS_FILE:?DELETION_RECEIPTS_FILE is required}"
: "${SOCIAL_MAN_RESTORE_CONFIRMATION:?SOCIAL_MAN_RESTORE_CONFIRMATION is required}"

command -v node >/dev/null
command -v psql >/dev/null
command -v pg_restore >/dev/null

for input_file in "$BACKUP_FILE" "$BACKUP_MANIFEST" "$DELETION_RECEIPTS_FILE"; do
  if [[ ! -f "$input_file" ]]; then
    echo "Required restore artifact is missing" >&2
    exit 1
  fi
done

restore_database="$(psql --dbname="$RESTORE_DATABASE_URL" --no-psqlrc --quiet --tuples-only --no-align --command='SELECT current_database()' | tr -d '[:space:]')"
if [[ ! "$restore_database" =~ ^[a-zA-Z0-9_-]*(restore|drill|test)[a-zA-Z0-9_-]*$ ]]; then
  echo "Restore target database name must explicitly contain restore, drill or test" >&2
  exit 1
fi
if [[ "$SOCIAL_MAN_RESTORE_CONFIRMATION" != "RESTORE INTO ${restore_database}" ]]; then
  echo "Restore confirmation does not match the resolved target database" >&2
  exit 1
fi

umask 077
restore_scratch="$(mktemp -d "${TMPDIR:-/tmp}/socialman-restore.XXXXXX")"
cleanup() {
  rm -rf -- "$restore_scratch"
}
trap cleanup EXIT INT TERM

plain_dump="$restore_scratch/socialman.dump"
plain_receipts="$restore_scratch/deletion-receipts.csv"
node scripts/backup-crypto.mjs decrypt "$BACKUP_FILE" "$plain_dump"
node scripts/verify-backup-manifest.mjs \
  "$BACKUP_MANIFEST" "$BACKUP_FILE" "$plain_dump"
node scripts/backup-crypto.mjs decrypt \
  "$DELETION_RECEIPTS_FILE" "$plain_receipts"
pg_restore --list "$plain_dump" >/dev/null

pg_restore \
  --clean \
  --if-exists \
  --exit-on-error \
  --single-transaction \
  --no-owner \
  --no-privileges \
  --dbname="$RESTORE_DATABASE_URL" \
  "$plain_dump"

psql --dbname="$RESTORE_DATABASE_URL" \
  --no-psqlrc \
  --set=ON_ERROR_STOP=1 <<SQL
CREATE TEMP TABLE restore_deletion_receipts (
  id uuid NOT NULL,
  workspace_id_hash char(64) NOT NULL,
  request_id uuid NOT NULL,
  requested_at timestamptz NOT NULL,
  completed_at timestamptz NOT NULL,
  backup_expiry_expected_at timestamptz NOT NULL,
  deleted_object_count integer NOT NULL,
  deletion_counts jsonb NOT NULL,
  receipt_hash char(64) NOT NULL
);
\copy restore_deletion_receipts FROM '$plain_receipts' WITH (FORMAT csv, HEADER true)

DELETE FROM "workspaces" workspace
WHERE encode(sha256(convert_to(workspace."id"::text, 'UTF8')), 'hex') IN (
  SELECT workspace_id_hash::text FROM restore_deletion_receipts
);

INSERT INTO "privacy_deletion_receipts" (
  "id", "workspaceIdHash", "requestId", "requestedAt", "completedAt",
  "backupExpiryExpectedAt", "deletedObjectCount", "deletionCounts", "receiptHash"
)
SELECT id, workspace_id_hash, request_id, requested_at, completed_at,
  backup_expiry_expected_at, deleted_object_count, deletion_counts, receipt_hash
FROM restore_deletion_receipts
ON CONFLICT DO NOTHING;
SQL

restore_summary="$(psql --dbname="$RESTORE_DATABASE_URL" --no-psqlrc --quiet --tuples-only --no-align --field-separator='|' --command='SELECT (SELECT COUNT(*) FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL), (SELECT COUNT(*) FROM "workspaces"), (SELECT COUNT(*) FROM "privacy_deletion_receipts")' | tr -d '[:space:]')"
echo "Restore drill completed for ${restore_database}: migrations|workspaces|deletion_receipts=${restore_summary}"
