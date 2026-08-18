#!/bin/sh
set -eu

psql \
  --dbname "${POSTGRES_DB}" \
  --set ON_ERROR_STOP=1 \
  --set app_password="${SOCIALMAN_APP_PASSWORD}" \
  --set worker_password="${SOCIALMAN_WORKER_PASSWORD}" \
  --set webhook_password="${SOCIALMAN_WEBHOOK_PASSWORD}" \
  --username "${POSTGRES_USER}" <<'SQL'
CREATE ROLE socialman_app
  LOGIN
  PASSWORD :'app_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;

CREATE ROLE socialman_worker
  LOGIN
  PASSWORD :'worker_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT BYPASSRLS;

CREATE ROLE socialman_webhook
  LOGIN
  PASSWORD :'webhook_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT BYPASSRLS;

CREATE SCHEMA IF NOT EXISTS social_man AUTHORIZATION socialman_owner;

GRANT CONNECT ON DATABASE socialman TO socialman_app, socialman_worker, socialman_webhook;
GRANT USAGE ON SCHEMA public TO socialman_app, socialman_worker, socialman_webhook;
GRANT USAGE ON SCHEMA social_man TO socialman_app, socialman_worker;

ALTER DEFAULT PRIVILEGES FOR ROLE socialman_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO socialman_app, socialman_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE socialman_owner IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO socialman_app, socialman_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE socialman_owner IN SCHEMA public
  GRANT USAGE ON TYPES TO socialman_app, socialman_worker;

ALTER DEFAULT PRIVILEGES FOR ROLE socialman_owner IN SCHEMA social_man
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE socialman_owner IN SCHEMA social_man
  GRANT EXECUTE ON FUNCTIONS TO socialman_app, socialman_worker;
SQL
