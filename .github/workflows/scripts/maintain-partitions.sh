#!/usr/bin/env bash
# Runs ../sql/maintain-partitions.sql as migrator (V3 §5.4). MIGRATOR_DATABASE_URL comes from the
# environment only. --drain also moves rows out of the default partitions.
# Usage: maintain-partitions.sh [--drain]    exit 0 done, 1 failed or needs attention
#
# Actions logs of this repository are public and psql's own messages name the server, so nothing but
# the INFO and ERROR lines raised by the SQL file is ever printed.
set -euo pipefail

fail() {
  echo "maintain-partitions: $1" >&2
  exit 1
}

drain=false
if [[ "$*" == --drain ]]; then
  drain=true
elif (($# > 0)); then
  fail 'usage: maintain-partitions.sh [--drain]'
fi

command -v psql >/dev/null || fail 'psql is not installed'
[[ -n "${MIGRATOR_DATABASE_URL:-}" ]] || fail 'MIGRATOR_DATABASE_URL is not set'
# The password travels in the environment: a command line is visible to every process on the host.
if [[ ! "$MIGRATOR_DATABASE_URL" =~ ^(postgres(ql)?://[^:/@]+):([^/@]+)@([^/?@]+)([^@]*)$ ||
  "$MIGRATOR_DATABASE_URL" == *[?\&]password=* ]]; then
  fail 'MIGRATOR_DATABASE_URL must have the form postgresql://<user>:<password>@<host>/<database>'
fi
password="${BASH_REMATCH[3]}"
host="${BASH_REMATCH[4]}"
url="${BASH_REMATCH[1]}@${host}${BASH_REMATCH[5]}"
host="${host%:*}"
decoded="${password//\\/\\\\}"
printf -v PGPASSWORD '%b' "${decoded//%/\\x}"
export PGPASSWORD PGCONNECT_TIMEOUT=15 PGAPPNAME=waggle-maintain-partitions

if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  for value in "$host" "$password" "$PGPASSWORD"; do
    echo "::add-mask::${value//%/%25}"
  done
fi

status=0
output="$(psql -X -q -w -v drain="$drain" -d "$url" \
  <"$(dirname "${BASH_SOURCE[0]}")/../sql/maintain-partitions.sql" 2>&1 >/dev/null)" || status=$?
report="$(sed -nE 's/^INFO: +//p; s/^ERROR: +/failed: /p' <<<"$output")"

# 3 is an SQL error, which the report already shows. Anything else is psql or the connection.
if ((status != 0 && status != 3)); then
  case "$output" in
    *'password authentication failed'*) reason='authentication failed' ;;
    *'no pg_hba.conf entry'*) reason='the server does not accept this address, role or TLS mode' ;;
    *certificate* | *SSL*) reason='TLS verification failed' ;;
    *'could not translate host name'*) reason='the host name does not resolve' ;;
    *) reason='the server did not answer, or the connection was lost' ;;
  esac
  report+="${report:+$'\n'}failed: no usable database connection, ${reason} (details withheld, this log may be public)"
fi

printf '%s\n' "$report"
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    printf '### Partition maintenance\n\n| Step | Result |\n| --- | --- |\n'
    sed -E 's/^([^:]+): (.*)$/| \1 | \2 |/' <<<"$report"
  } >>"$GITHUB_STEP_SUMMARY"
fi
((status == 0)) || exit 1
