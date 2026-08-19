#!/usr/bin/env bash
set -Eeuo pipefail

: "${DATABASE_MIGRATION_URL:?DATABASE_MIGRATION_URL is required}"
: "${BACKUP_OUTPUT_DIR:?BACKUP_OUTPUT_DIR is required}"

command -v node >/dev/null
command -v psql >/dev/null

umask 077
mkdir -p -- "$BACKUP_OUTPUT_DIR"
receipt_output_dir="$(cd -- "$BACKUP_OUTPUT_DIR" && pwd -P)"
receipt_scratch="$(mktemp -d "${TMPDIR:-/tmp}/socialman-receipts.XXXXXX")"
cleanup() {
  rm -rf -- "$receipt_scratch"
}
trap cleanup EXIT INT TERM

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
plain_receipts="$receipt_scratch/deletion-receipts.csv"
encrypted_staging="$receipt_output_dir/.socialman-deletion-receipts-${timestamp}.csv.enc.part"
encrypted_receipts="$receipt_output_dir/socialman-deletion-receipts-${timestamp}.csv.enc"

if [[ -e "$encrypted_receipts" ]]; then
  echo "Deletion receipt artifact already exists" >&2
  exit 1
fi

psql --dbname="$DATABASE_MIGRATION_URL" \
  --no-psqlrc \
  --quiet \
  --csv \
  --command='SELECT "id", "workspaceIdHash", "requestId", "requestedAt", "completedAt", "backupExpiryExpectedAt", "deletedObjectCount", "deletionCounts"::text, "receiptHash" FROM "privacy_deletion_receipts" ORDER BY "completedAt", "id"' \
  > "$plain_receipts"
node scripts/backup-crypto.mjs encrypt "$plain_receipts" "$encrypted_staging"
mv -- "$encrypted_staging" "$encrypted_receipts"

echo "Encrypted deletion receipt ledger: $encrypted_receipts"
