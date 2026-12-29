#!/usr/bin/env bash
# Fails if an image runs as root, ships a native imaging or banned package, or contains secrets or fixtures.
# Usage: check-image.sh IMAGE...
set -euo pipefail

for image in "$@"; do
  docker run --rm -i --entrypoint sh "$image" -eu <<'SH' || { echo "check-image: $image FAILED" >&2; exit 1; }
[ "$(id -u)" -ne 0 ] || { echo "runs as root"; exit 1; }
found="$(find / \( -path /proc -o -path /sys \) -prune -o \( \
  -path '*/node_modules/canvas' -o -path '*/node_modules/sharp' -o -path '*/node_modules/@img' \
  -o -path '*/node_modules/gbstats' -o -name 'libvips*' \
  -o -path '/app/*' \( -name '.env*' -o -name '.dev.vars*' -o -name '*.pem' -o -name '*.key' -o -name .git \) \
  -o -path '/app/packages/*/fixtures' \) -print 2>/dev/null || true)"
[ -z "$found" ] || { echo "$found"; exit 1; }
SH
  echo "check-image: $image ok"
done
