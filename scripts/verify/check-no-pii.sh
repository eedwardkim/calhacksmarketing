#!/usr/bin/env bash
# G0 hygiene gate: synthetic contact data only (V3 §8 #6, §11). Every email address must end exactly in
# the RFC 2606 example.invalid domain; fixtures carry no phone or SSN shaped values.
# Prints file:line:rule only, never the matched text.
# Usage: check-no-pii.sh [root]    exit 0 clean, 1 violations, 2 scan error
set -euo pipefail
export LC_ALL=C

ROOT="${1:-"$(dirname "${BASH_SOURCE[0]}")/../.."}"
cd -- "$ROOT" || exit 2

EXCLUDES=(
  --exclude-dir=.git --exclude-dir=node_modules --exclude-dir=.next --exclude-dir='.next-*'
  --exclude-dir=coverage --exclude-dir=dist
)
FINDINGS=""

# scan RULE DIR PATTERN    The matched line is dropped inside the pipe; a grep failure is fatal.
scan() {
  local rule=$1 dir=$2 pattern=$3 out status=0
  out="$(grep -rInPZ --color=never "${EXCLUDES[@]}" -e "$pattern" "$dir" |
    sed -E "s/^(\.\/)?(.*)\x00([0-9]+):.*$/\2:\3:${rule}/; /^pnpm-lock\.yaml:/d")" || status=$?
  if ((status > 1)); then
    echo "check-no-pii: scan error in rule ${rule}" >&2
    exit 2
  fi
  if [[ -n "$out" ]]; then FINDINGS+="$out"$'\n'; fi
}

# The last label must start with a letter, so pkg@1.2.3 and @scope/pkg@22.1.0 are not addresses;
# neither is a logo@2x.png asset. %40 is the URL-encoded form.
scan non-synthetic-email . '[A-Za-z0-9._%+\x80-\xff-](?:@|%40)(?!example\.invalid(?![\w-]|\.\w))(?!\dx\.(?:png|jpe?g|webp|gif|svg)(?!\w))(?:[A-Za-z0-9\x80-\xff](?:[A-Za-z0-9\x80-\xff-]*[A-Za-z0-9\x80-\xff])?\.)+(?:xn--[A-Za-z0-9-]+|[A-Za-z\x80-\xff]{2,})(?![\w-])'

if [[ -d infra/fixtures ]]; then
  scan us-phone-number infra/fixtures '(?i)(?<![\w.-])(?:\+?1[\s.-]?)?(?:\(\d{3}\)[\s.-]?|\d{3}[\s.-])\d{3}[\s.-]\d{4}(?![\w-])|\+1\d{10}(?!\d)|(?:phone|mobile|tel|sms|cell)\w*["'\'']?\s*[:=]\s*["'\'']?\d{10}(?!\d)'
  scan ssn-shaped-value infra/fixtures '(?i)(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])|ssn\w*["'\'']?\s*[:=]\s*["'\'']?\d{9}(?!\d)'
fi

if [[ -n "$FINDINGS" ]]; then
  printf '%s' "$FINDINGS" | sort -u
  echo "check-no-pii: FAILED" >&2
  exit 1
fi
echo "check-no-pii: ok"
