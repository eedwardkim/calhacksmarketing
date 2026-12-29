#!/usr/bin/env bash
# Runs every property-based unit test ten times. The tests fix numRuns at 200 and draw a new random seed for
# each run, so this gives the 2,000 cases per property of V3 §11. A failure prints its seed and path.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."

mapfile -t files < <(git grep -l "from 'fast-check'" -- '*.test.ts' ':!*.db.test.ts')
((${#files[@]} > 0)) || { echo 'fuzz: no property test found' >&2; exit 1; }
printf 'fuzz: %s\n' "${files[@]}"
for round in {1..10}; do
  echo "fuzz: round $round of 10"
  pnpm exec vitest run --project unit "${files[@]}"
done
