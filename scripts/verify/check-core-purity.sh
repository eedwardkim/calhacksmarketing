#!/usr/bin/env bash
# G0 hygiene gate: core packages and apps stay tenant-agnostic and never branch on a connector name
# (V3 §1 rule 1, §2.4, §8 #6, §11 G0). Prints file:line:rule only.
# Usage: check-core-purity.sh [root]    exit 0 clean, 1 violations, 2 scan error
set -euo pipefail
export LC_ALL=C

ROOT="${1:-"$(dirname "${BASH_SOURCE[0]}")/../.."}"
cd -- "$ROOT" || exit 2

EXCLUDES=(
  --exclude-dir=.git --exclude-dir=node_modules --exclude-dir=.next --exclude-dir='.next-*'
  --exclude-dir=coverage --exclude-dir=dist
)
# The only two places where tenant wording is legitimate.
TENANT_PATHS='^packages/connectors/hive/|(^|/)presets/calhacks/'
CORE_PACKAGES=(contracts db attribution metrics ingest governance connector-sdk conversion-sdk)

FINDINGS=""

SOURCE_DIRS=()
for dir in packages apps; do
  if [[ -d "$dir" ]]; then SOURCE_DIRS+=("$dir"); fi
done
if ((${#SOURCE_DIRS[@]} == 0)); then
  echo "check-core-purity: no packages/ or apps/ directory under the given root" >&2
  exit 2
fi

# scan RULE PATTERN SKIP_PATH_ERE [grep args and paths...]
scan() {
  local rule=$1 pattern=$2 skip=$3 out status=0
  shift 3
  out="$(grep -rInPZ --color=never "${EXCLUDES[@]}" -e "$pattern" "$@" |
    sed -E "s/^(\.\/)?(.*)\x00([0-9]+):.*$/\2:\3:${rule}/; ${skip:+\\#${skip}#d}")" || status=$?
  if ((status > 1)); then
    echo "check-core-purity: scan error in rule ${rule}" >&2
    exit 2
  fi
  if [[ -n "$out" ]]; then FINDINGS+="$out"$'\n'; fi
}
# *.tsbuildinfo is compiler cache, not source: it lists symbols from node_modules typings.
core() { scan "$1" "(?i)$2" "$TENANT_PATHS" --exclude='*.tsbuildinfo' "${SOURCE_DIRS[@]}"; }

# --- banned vocabulary -----------------------------------------------------------------------------
core banned-tenant-host 'go\.hackberkeley\.org|hackberkeley|calhacks\.io'
core banned-tenant-name 'cal[\s_-]*hacks'
core banned-hackathon 'hackathon'
core banned-hacker 'hacker'
core banned-only-hive-can 'only\s+hive\s+can'
core banned-stalled-apps 'stalled[\s_-]*apps'
core banned-admissions 'admissions'
core banned-essays 'essays'
core banned-resume 'resume' # V3 lists the bare word, so identifiers that contain it are findings too
core banned-hive-arrivals 'hive_arrivals'
core banned-hive-sdk 'packages/hive-sdk'
core banned-atk '\batk\b|via=<atk>'
core banned-m1-switch '\bm1_switch\b|m1[\s-]+switch'
core banned-ledger-seq 'ledger_seq'
core banned-replay-watermark 'r2_replay_watermark'
core banned-gbstats 'gbstats'
core banned-types-jstat '@types/jstat'

# --- connector-name branching ----------------------------------------------------------------------
NAME='["'\''`](?:hive|sendgrid)["'\''`]'
core connector-name-branch "[!=]==?\\s*${NAME}|${NAME}\\s*[!=]==?|\\bcase\\s+${NAME}"

# --- dependency graph ------------------------------------------------------------------------------
# Neither package exists on npm (V3 §1), so an entry in a manifest or the lockfile is a squatted name.
scan nonexistent-dependency 'gbstats|@types[/+]jstat' '' --include=package.json --include=pnpm-lock.yaml .

MANIFESTS=()
for name in "${CORE_PACKAGES[@]}"; do
  if [[ -f "packages/$name/package.json" ]]; then MANIFESTS+=("packages/$name/package.json"); fi
done
if ((${#MANIFESTS[@]} > 0)); then
  scan core-depends-on-connector '@waggle/connectors-' '' -H "${MANIFESTS[@]}"
fi

if [[ -n "$FINDINGS" ]]; then
  printf '%s' "$FINDINGS" | sort -u
  echo "check-core-purity: FAILED" >&2
  exit 1
fi
echo "check-core-purity: ok"
