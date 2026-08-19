#!/usr/bin/env bash
set -Eeuo pipefail

: "${DATABASE_MIGRATION_URL:?DATABASE_MIGRATION_URL is required}"
: "${BACKUP_OUTPUT_DIR:?BACKUP_OUTPUT_DIR is required}"
: "${BACKUP_KEY_VERSION:?BACKUP_KEY_VERSION is required}"

if [[ ! "$BACKUP_KEY_VERSION" =~ ^[a-zA-Z0-9._:-]{1,80}$ ]]; then
  echo "BACKUP_KEY_VERSION has an invalid format" >&2
  exit 1
fi

command -v node >/dev/null
command -v pg_dump >/dev/null
command -v pg_restore >/dev/null
command -v psql >/dev/null
command -v sha256sum >/dev/null

umask 077
mkdir -p -- "$BACKUP_OUTPUT_DIR"
backup_output_dir="$(cd -- "$BACKUP_OUTPUT_DIR" && pwd -P)"
backup_scratch="$(mktemp -d "${TMPDIR:-/tmp}/socialman-backup.XXXXXX")"
cleanup() {
  rm -rf -- "$backup_scratch"
}
trap cleanup EXIT INT TERM

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
created_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
database_name="$(psql --dbname="$DATABASE_MIGRATION_URL" --no-psqlrc --quiet --tuples-only --no-align --command='SELECT current_database()' | tr -d '[:space:]')"
if [[ ! "$database_name" =~ ^[a-zA-Z0-9_-]{1,63}$ ]]; then
  echo "Database returned an unsafe name" >&2
  exit 1
fi

plain_dump="$backup_scratch/socialman.dump"
encrypted_staging="$backup_output_dir/.socialman-${database_name}-${timestamp}.dump.enc.part"
encrypted_dump="$backup_output_dir/socialman-${database_name}-${timestamp}.dump.enc"
manifest_staging="$backup_output_dir/.socialman-${database_name}-${timestamp}.manifest.json.part"
manifest="$backup_output_dir/socialman-${database_name}-${timestamp}.manifest.json"

if [[ -e "$encrypted_dump" || -e "$manifest" ]]; then
  echo "Backup artifact already exists" >&2
  exit 1
fi

pg_dump --dbname="$DATABASE_MIGRATION_URL" \
  --format=custom \
  --compress=9 \
  --no-owner \
  --no-privileges \
  --file="$plain_dump"
pg_restore --list "$plain_dump" >/dev/null

plain_sha256="$(sha256sum "$plain_dump" | cut -d ' ' -f 1)"
plain_bytes="$(wc -c < "$plain_dump" | tr -d '[:space:]')"
node scripts/backup-crypto.mjs encrypt "$plain_dump" "$encrypted_staging"
encrypted_sha256="$(sha256sum "$encrypted_staging" | cut -d ' ' -f 1)"
encrypted_bytes="$(wc -c < "$encrypted_staging" | tr -d '[:space:]')"
mv -- "$encrypted_staging" "$encrypted_dump"

printf '%s\n' \
  '{' \
  '  "format": "social-man-postgresql-backup-v1",' \
  "  \"createdAt\": \"${created_at}\"," \
  "  \"database\": \"${database_name}\"," \
  "  \"keyVersion\": \"${BACKUP_KEY_VERSION}\"," \
  "  \"plaintextSha256\": \"${plain_sha256}\"," \
  "  \"plaintextBytes\": ${plain_bytes}," \
  "  \"encryptedSha256\": \"${encrypted_sha256}\"," \
  "  \"encryptedBytes\": ${encrypted_bytes}" \
  '}' > "$manifest_staging"
mv -- "$manifest_staging" "$manifest"

echo "Encrypted backup: $encrypted_dump"
echo "Backup manifest: $manifest"
