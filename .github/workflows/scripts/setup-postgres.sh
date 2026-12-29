#!/usr/bin/env bash
# Prepares the PostgreSQL service of a CI job: bootstraps the roles with 00-roles.sh and exports the four
# database URLs plus every application variable to the later steps. All values are generated per run.
# Needs POSTGRES_PASSWORD, the admin password of the service. PGPORT defaults to 5432.
set -euo pipefail
: "${POSTGRES_PASSWORD:?}" "${GITHUB_ENV:?}"
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."

admin_password="$POSTGRES_PASSWORD"
server="127.0.0.1:${PGPORT:-5432}/waggle"
generated="$(node infra/docker/local-env.mjs)"
eval "$generated"
for password in "$MIGRATOR_DB_PASSWORD" "$APP_WEB_DB_PASSWORD" "$APP_WORKER_DB_PASSWORD"; do
  echo "::add-mask::$password"
done

export MIGRATOR_DB_PASSWORD APP_WEB_DB_PASSWORD APP_WORKER_DB_PASSWORD
PGHOST=127.0.0.1 PGPASSWORD="$admin_password" POSTGRES_USER=postgres POSTGRES_DB=waggle \
  bash infra/docker/pg-init/00-roles.sh

# The bare passwords stay in this step.
{
  sed -E "/^(POSTGRES_PASSWORD|[A-Z_]+_DB_PASSWORD|DATABASE_URL|WORKER_DATABASE_URL)=/d; s/^([A-Z0-9_]+)='(.*)'\$/\1=\2/" <<<"$generated"
  echo "TEST_DATABASE_URL=postgres://postgres:${admin_password}@${server}"
  echo "MIGRATOR_DATABASE_URL=postgres://migrator:${MIGRATOR_DB_PASSWORD}@${server}"
  echo "DATABASE_URL=postgres://app_web:${APP_WEB_DB_PASSWORD}@${server}"
  echo "WORKER_DATABASE_URL=postgres://app_worker:${APP_WORKER_DB_PASSWORD}@${server}"
  echo "LANE_ID=ci"
} >>"$GITHUB_ENV"
