#!/usr/bin/env bash
# Creates the four canonical database roles (V3 §5.1). Safe to run repeatedly.
#
# Runs as the cluster admin, either from /docker-entrypoint-initdb.d or by hand with the usual
# PG* connection variables. Login credentials come only from the environment and are read inside
# psql with \getenv, so they never reach a command line, a file or the server's statement log.
set -euo pipefail

: "${MIGRATOR_DB_PASSWORD:?MIGRATOR_DB_PASSWORD is required}"
: "${APP_WEB_DB_PASSWORD:?APP_WEB_DB_PASSWORD is required}"
: "${APP_WORKER_DB_PASSWORD:?APP_WORKER_DB_PASSWORD is required}"
export MIGRATOR_DB_PASSWORD APP_WEB_DB_PASSWORD APP_WORKER_DB_PASSWORD

admin_user="${POSTGRES_USER:-${PGUSER:-postgres}}"
app_db="${POSTGRES_DB:-${PGDATABASE:-postgres}}"

psql -X -q -v ON_ERROR_STOP=1 -v app_db="$app_db" --username "$admin_user" --dbname "$app_db" <<'SQL'
SET log_statement = 'none';
SET log_min_error_statement = 'panic';
SET password_encryption = 'scram-sha-256';
SET client_min_messages = 'warning';

\getenv migrator_pw MIGRATOR_DB_PASSWORD
\getenv app_web_pw APP_WEB_DB_PASSWORD
\getenv app_worker_pw APP_WORKER_DB_PASSWORD

SELECT format('CREATE ROLE %I', r)
FROM unnest(ARRAY['migrator', 'app_web', 'app_worker', 'waggle_resolver']) AS r
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)
\gexec

-- Attributes are re-applied on every run, so a drifted role is repaired, not just detected.
ALTER ROLE migrator   LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION INHERIT PASSWORD :'migrator_pw';
ALTER ROLE app_web    LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION INHERIT PASSWORD :'app_web_pw';
ALTER ROLE app_worker LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION INHERIT PASSWORD :'app_worker_pw';

-- The resolver can never log in and has no credential. BYPASSRLS is reachable only through the
-- seven SECURITY DEFINER functions it owns.
ALTER ROLE waggle_resolver NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS PASSWORD NULL;

-- SET lets migrations transfer function ownership; INHERIT FALSE keeps BYPASSRLS away from migrator.
GRANT waggle_resolver TO migrator WITH INHERIT FALSE, SET TRUE;

-- migrator owns the application database, which gives it CREATE for its own schemas.
SELECT format('ALTER DATABASE %I OWNER TO migrator', :'app_db')
WHERE :'app_db' NOT IN ('postgres', 'template0', 'template1')
\gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO app_web, app_worker', :'app_db')
\gexec
SQL

echo "00-roles: migrator, app_web, app_worker and waggle_resolver are configured"
