#!/usr/bin/env bash
# Runs maintain-partitions.sh against its own scratch database. Needs psql 16, pnpm and the four
# database URLs of the test cluster. Dates are relative to today: the job has no clock override.
set -euo pipefail
export LC_ALL=C # sort order and grep must not depend on the host
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."

: "${TEST_DATABASE_URL:?}" "${MIGRATOR_DATABASE_URL:?}" "${DATABASE_URL:?}" "${WORKER_DATABASE_URL:?}"
unset GITHUB_ACTIONS GITHUB_STEP_SUMMARY

SCRIPT=.github/workflows/scripts/maintain-partitions.sh
MARKER=synthetic-row-marker
ORG_A=01940000-0000-7000-8000-00000000000a # exists, suspended
ORG_B=01940000-0000-7000-8000-00000000000b # exists nowhere
db="$(printf 'waggle_scratch_l7_part_%04x%04x' "$RANDOM" "$RANDOM")"
tmp="$(mktemp -d)"

on_db() {
  local base="${1%%\?*}"
  printf '%s/%s%s' "${base%/*}" "$2" "${1#"$base"}"
}
admin="$(on_db "$TEST_DATABASE_URL" postgres)"
migrator="$(on_db "$MIGRATOR_DATABASE_URL" "$db")"
app_web="$(on_db "$DATABASE_URL" "$db")"
app_worker="$(on_db "$WORKER_DATABASE_URL" "$db")"

# query URL [psql args]    SQL on stdin; the password stays off the command line
query() {
  local url=$1
  shift
  [[ "$url" =~ ^([^:]+://[^:/@]+):([^/@]+)@(.+)$ ]]
  PGPASSWORD="$(printf '%b' "${BASH_REMATCH[2]//%/\\x}")" \
    psql -X -q -At -v ON_ERROR_STOP=1 -d "${BASH_REMATCH[1]}@${BASH_REMATCH[3]}" "$@"
}

cleanup() {
  query "$admin" <<<"SET client_min_messages = error; DROP DATABASE IF EXISTS $db WITH (FORCE);" || true
  rm -rf "$tmp"
}
trap cleanup EXIT

die() {
  echo "FAIL: $1" >&2
  if [[ -f "$tmp/out" ]]; then sed 's/^/    /' "$tmp/out" >&2; fi
  exit 1
}
ok() { echo "ok: $1"; }

# run EXPECTED_STATUS URL [args]
run() {
  local expected=$1 url=$2 status=0
  shift 2
  MIGRATOR_DATABASE_URL="$url" bash "$SCRIPT" "$@" >"$tmp/out" 2>&1 || status=$?
  cat "$tmp/out" >>"$tmp/all"
  ((status == expected)) || die "exit status $status instead of $expected"
}
has() { grep -qE -- "$1" "$tmp/out" || die "output lacks: $1"; }
hasnt() { if grep -qE -- "$1" "$tmp/out"; then die "output has: $1"; fi; }

# Everything the job may change: name, bounds, RLS, policies and grants of each partition.
catalog() {
  query "$migrator" <<'SQL'
SET TIME ZONE 'UTC';
SELECT c.relname, pg_get_expr(c.relpartbound, c.oid), c.relrowsecurity, c.relforcerowsecurity,
  c.relowner::regrole, array_remove(c.relacl, NULL)::text,
  (SELECT string_agg(concat_ws(' ', polname, polcmd, polpermissive, polroles::regrole[], pg_get_expr(polqual, polrelid),
     pg_get_expr(polwithcheck, polrelid)), ', ' ORDER BY polname) FROM pg_policy WHERE polrelid = c.oid)
FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
WHERE i.inhparent IN ('event'::regclass, 'event_dedupe'::regclass) ORDER BY c.relname;
SQL
}
default_rows() {
  query "$migrator" <<'SQL'
SELECT 'event', e::text FROM event_default e UNION ALL SELECT 'dedupe', d::text FROM event_dedupe_default d ORDER BY 1, 2;
SQL
}
snapshot() {
  catalog >"$tmp/$1.catalog"
  default_rows >"$tmp/$1.rows"
}
same() { diff -u "$tmp/$1" "$tmp/$2" >"$tmp/out" || die "$3"; }

# --- setup -----------------------------------------------------------------------------------------
query "$admin" <<<"CREATE DATABASE $db OWNER migrator;"
MIGRATOR_DATABASE_URL="$migrator" pnpm -s db:migrate >"$tmp/out" 2>&1 || die 'migration failed'

# Months by distance from the current one. Retention keeps 13 whole months: -13 is the oldest kept.
read -r M_OLDER M_OLD M_EDGE M_NEAR M_LAST M_FAR1 M_FAR2 M_FAR3 < <(query "$migrator" <<'SQL'
SELECT string_agg(to_char(date_trunc('month', now() AT TIME ZONE 'UTC') + make_interval(months => i), 'YYYY_MM'), ' ' ORDER BY i)
FROM unnest(ARRAY[-240, -14, -13, 11, 12, 40, 41, 42]) i;
SQL
)
# Test-only counterpart of the job's own partition DDL.
helpers="
CREATE FUNCTION pg_temp.month(p_name text, p_like text) RETURNS void LANGUAGE plpgsql AS \$\$
DECLARE
  v_parent text := left(p_name, -8);
  v_from timestamp := to_date(right(p_like, 7), 'YYYY_MM');
BEGIN
  EXECUTE format('CREATE TABLE IF NOT EXISTS %I PARTITION OF %I FOR VALUES FROM (%L) TO (%L)', p_name, v_parent, v_from, v_from + interval '1 month');
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', p_name);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', p_name);
  EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (%s) WITH CHECK (%2\$s)', p_name, 'org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid');
END \$\$;
CREATE FUNCTION pg_temp.put(p_org uuid, p_month text, p_n int) RETURNS void LANGUAGE plpgsql AS \$\$
DECLARE
  v_month date := to_date(p_month, 'YYYY_MM');
BEGIN
  PERFORM set_config('app.org_id', p_org::text, true);
  INSERT INTO event (org_id, occurred_at, id, event_id, event_type, schema_version, payload_json, provenance)
  SELECT p_org, v_month + make_interval(days => i), ('01940000-0000-7000-8000-' || lpad(i::text, 12, '0'))::uuid,
    '$MARKER-' || i, 'arrival', 1, '{\"note\": \"$MARKER\"}', 'first_party' FROM generate_series(1, p_n) i;
  INSERT INTO event_dedupe (org_id, bucket_month, source_namespace, dedupe_key, expires_at)
  SELECT p_org, v_month, 'test', '$MARKER-' || i, now() FROM generate_series(1, p_n) i;
END \$\$;
SET client_min_messages = warning;
SET TIME ZONE 'UTC';
"

# --- fresh schema ----------------------------------------------------------------------------------
run 0 "$migrator"
has '^verified: '
snapshot fresh
run 0 "$migrator"
hasnt '^(created|dropped|blocked|failed)'
snapshot again
same fresh.catalog again.catalog 'a second run changed the partitions'
ok 'a run with nothing to do changes nothing'

# --- missing months and retention ------------------------------------------------------------------
query "$migrator" >/dev/null <<SQL
$helpers
DROP TABLE event_$M_LAST, event_dedupe_$M_LAST, event_$M_NEAR;
SELECT pg_temp.month(n, n) FROM unnest(ARRAY['event_$M_OLDER', 'event_$M_OLD', 'event_$M_EDGE', 'event_dedupe_$M_OLD']) n;
SQL
snapshot broken
GITHUB_STEP_SUMMARY="$tmp/summary" run 0 "$migrator"
for name in "event_$M_LAST" "event_dedupe_$M_LAST" "event_$M_NEAR"; do has "^created: $name\$"; done
for name in "event_$M_OLDER" "event_$M_OLD"; do has "^dropped: $name \\([0-9]+ [a-zA-Z]+\\)\$"; done
has "^needs confirmation: .*event_dedupe_$M_OLD \\([0-9]+ [a-zA-Z]+\\).* past 13 months"
hasnt "event_$M_EDGE"
snapshot repaired
# The recreated months must equal what the migration made, and only the two expired ones may be gone.
sort -u "$tmp/fresh.catalog" "$tmp/broken.catalog" | grep -vE "^event_($M_OLDER|$M_OLD)\\|" >"$tmp/expected.catalog"
sort -o "$tmp/expected.catalog" "$tmp/expected.catalog"
sort -o "$tmp/repaired.catalog" "$tmp/repaired.catalog"
same expected.catalog repaired.catalog 'recreated or retained partitions are not as expected'
grep -q "^event_$M_EDGE|" "$tmp/repaired.catalog" || die 'the partition at the retention boundary is gone'
grep -qF "| created | event_$M_NEAR |" "$tmp/summary" || die 'the job summary lacks a row'
ok 'missing months come back as migrated, retention keeps 13 months, event_dedupe is only reported'

# --- rows in the default partitions ----------------------------------------------------------------
query "$migrator" >/dev/null <<SQL
$helpers
DROP TABLE event_$M_LAST, event_dedupe_$M_LAST, event_$M_NEAR;
SELECT pg_temp.month(n, n) FROM unnest(ARRAY['event_$M_OLD']) n;
BEGIN;
SELECT set_config('app.org_id', '$ORG_A', true);
INSERT INTO organization (id, slug, name, status) VALUES ('$ORG_A', 'synthetic', 'Synthetic', 'suspended');
SELECT pg_temp.put('$ORG_A', '$M_LAST', 1), pg_temp.put('$ORG_A', '$M_FAR1', 2), pg_temp.put('$ORG_A', '$M_OLDER', 1);
SELECT pg_temp.put('$ORG_B', '$M_FAR1', 3), pg_temp.put('$ORG_B', '$M_FAR2', 4);
COMMIT;
SQL
snapshot dirty
run 1 "$migrator"
has '^failed: event_default holds 11 rows and event_dedupe_default 11, .*docs/deploy/partition-maintenance.md'
has "^created: event_$M_NEAR\$"
has "^blocked: event_$M_LAST, "
has "event_dedupe_$M_LAST is missing"
has "^kept: event_$M_OLD "
hasnt '^dropped'
snapshot refused
same dirty.rows refused.rows 'a normal run changed default rows'
ok 'default rows fail a normal run, which still adds the other months and drops nothing'

# event_dedupe is drained first, so a name clash on event fails halfway through the transaction.
query "$migrator" <<<"CREATE TABLE event_$M_FAR2 (org_id uuid);"
run 1 "$migrator" --drain
has '^failed: .*already exists'
hasnt '^(drained|created)'
snapshot clash
same refused.rows clash.rows 'a failed drain changed default rows'
same refused.catalog clash.catalog 'a failed drain left partitions behind'

query "$migrator" <<SQL
DROP TABLE event_$M_FAR2;
BEGIN;
SET LOCAL app.org_id = '$ORG_A';
INSERT INTO event (org_id, occurred_at, id, event_id, event_type, schema_version, payload_json, provenance)
VALUES ('$ORG_A', 'infinity', '$ORG_A', '$MARKER', 'arrival', 1, '{}', 'first_party');
COMMIT;
SQL
run 1 "$migrator" --drain
has '^failed: drain refused, nothing was moved: 1 rows in event_default have an infinite occurred_at'
snapshot infinite
same refused.catalog infinite.catalog 'a refused drain left partitions behind'
query "$migrator" <<<"DELETE FROM event_default WHERE occurred_at = 'infinity';"
[[ "$(default_rows)" == "$(<"$tmp/refused.rows")" ]] || die 'a refused drain changed default rows'
ok 'a drain is all or nothing'

run 0 "$migrator" --drain
has "^drained: 11 rows from event_default into event_$M_OLDER, event_$M_LAST, event_$M_FAR1, event_$M_FAR2\$"
has "^drained: 11 rows from event_dedupe_default into event_dedupe_$M_OLDER, event_dedupe_$M_LAST, event_dedupe_$M_FAR1, event_dedupe_$M_FAR2\$"
has "^kept: event_$M_OLDER "
hasnt '^dropped'
snapshot drained
[[ ! -s "$tmp/drained.rows" ]] || die 'default partitions are not empty'
# Apart from name and bounds, a drained month is configured like any migrated one.
[[ "$(grep -v '_default|' "$tmp/drained.catalog" | cut -d'|' -f3- | sort -u | wc -l)" == 1 ]] || die 'drained partitions differ'

# Every column survives, and app_web sees a row only under the organization that owns it.
every_row="SELECT 'event', e::text FROM event e UNION ALL SELECT 'dedupe', d::text FROM event_dedupe d ORDER BY 1, 2;"
[[ -z "$(query "$app_web" <<<"$every_row")" ]] || die 'app_web reads drained rows without app.org_id'
for org in "$ORG_A" "$ORG_B"; do
  query "$app_web" <<<"SET app.org_id = '$org'; $every_row" >"$tmp/$org.visible"
  grep -F "($org," "$tmp/refused.rows" >"$tmp/$org.expected"
  same "$org.expected" "$org.visible" 'an organization does not read exactly its own drained rows'
done
ok 'a drain moves the rows of both organizations and app.org_id still separates them'

run 0 "$migrator"
has "^dropped: event_$M_OLDER "
has "^dropped: event_$M_OLD "
hasnt '^dropped: event_dedupe'
ok 'the next normal run applies retention to drained months'

# --- drift -----------------------------------------------------------------------------------------
query "$migrator" >/dev/null <<SQL
$helpers
SELECT pg_temp.month('event_$M_OLD', 'event_$M_FAR3');
ALTER TABLE event_$M_NEAR NO FORCE ROW LEVEL SECURITY;
GRANT SELECT (org_id) ON event_$M_FAR1 TO app_web;
ALTER POLICY tenant_isolation ON event_dedupe_$M_NEAR USING (true);
SQL
run 1 "$migrator"
has "^failed: .*event_$M_OLD has a name that does not match its bounds"
has "event_$M_NEAR does not enable and force row level security"
has "event_$M_FAR1 grants privileges to app_web"
has "event_dedupe_$M_NEAR lacks the expected tenant_isolation policy"
hasnt '^dropped'
ok 'drift in names, RLS, policies or grants fails the run'

# --- who may run it, and what it prints ------------------------------------------------------------
for url in "$app_web" "$app_worker"; do
  run 1 "$url" --drain
  has '^failed: refused: partition maintenance runs only as migrator$'
done
run 1 ''
has 'MIGRATOR_DATABASE_URL is not set'
run 1 "$migrator" --drop
has 'usage: '

# The same key serializes this job with db:migrate.
key="$(sed -nE 's/^const ADVISORY_LOCK_KEY = ([0-9_]+);$/\1/p' packages/db/src/migrator.ts)"
grep -qF "pg_advisory_lock(${key//_/})" .github/workflows/sql/maintain-partitions.sql || die 'advisory lock key differs from migrator.ts'

password_marker='a%25%5Cb'
GITHUB_ACTIONS=true run 1 "postgresql://migrator:${password_marker}@db.nowhere.invalid:5432/none"
has '^failed: no usable database connection, '
for mask in db.nowhere.invalid 'a%2525%255Cb' 'a%25\b'; do
  grep -qxF "::add-mask::$mask" "$tmp/out" || die "missing mask $mask"
done
[[ "$migrator" =~ @([^:/?]+) ]]
grep -v '^::add-mask::' "$tmp/all" >"$tmp/public"
if grep -qiF -e "${BASH_REMATCH[1]}" -e nowhere -e "$password_marker" -e 'a%\b' \
  -e "$MARKER" -e "$ORG_A" -e "$ORG_B" "$tmp/public"; then
  die 'the output contains a password, a host name or row values'
fi
ok 'only migrator may run it, and the output names neither the server nor any row value'
