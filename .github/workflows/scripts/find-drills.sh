#!/usr/bin/env bash
# Prints drills=["tm-d-01",...], the drills that have a test file. Each other one gets a notice on stderr:
# a missing drill must never look like a passed one.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."

declare -A criteria=(
  [tm-d-01]='PostgreSQL restore, then replay of the erasure_ledger in UUIDv7 order before traffic reopens'
  [tm-d-02]='outage buffer replay with 200 of 200 events recovered and at most 25 connections at peak'
  [tm-sec-16]='dynamic-join canary: no linkedin_api value reaches a query, seal, export or AI path'
)
found=()
for id in tm-d-01 tm-d-02 tm-sec-16; do
  if [[ -n "$(git ls-files -- "*${id}*.test.ts")" ]]; then
    found+=("\"$id\"")
  else
    echo "::notice title=${id^^} is NOT IMPLEMENTED::No test file exists yet. It has to prove: ${criteria[$id]}" >&2
  fi
done
(IFS=,; echo "drills=[${found[*]}]")
