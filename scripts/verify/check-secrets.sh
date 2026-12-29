#!/usr/bin/env bash
# G0 hygiene gate: no credentials, tenant identifiers or real hostnames anywhere in the public repo
# (V3 §8 #6). Prints file:line:rule only, never the matched text.
# Usage: check-secrets.sh [root]    exit 0 clean, 1 violations, 2 scan error
set -euo pipefail
export LC_ALL=C # every byte is a valid character, so grep -P never skips a file as "binary" over encoding

ROOT="${1:-"$(dirname "${BASH_SOURCE[0]}")/../.."}"
cd -- "$ROOT" || exit 2

EXCLUDES=(
  --exclude-dir=.git --exclude-dir=node_modules --exclude-dir=.next --exclude-dir='.next-*'
  --exclude-dir=coverage --exclude-dir=dist
)
FINDINGS=""

record() { if [[ -n "$1" ]]; then FINDINGS+="$1"$'\n'; fi; }

# scan RULE PATTERN [SKIP_PATH_ERE] [extra grep args...]
# The matched line is dropped inside the pipe; an unreadable file or a regex failure is fatal, not a pass.
scan() {
  local rule=$1 pattern=$2 skip=${3:-} out status=0
  shift $(($# > 2 ? 3 : 2))
  out="$(grep -rInPZ --color=never "${EXCLUDES[@]}" "$@" -e "$pattern" "${SCOPE:-.}" |
    sed -E "s/^(\.\/)?(.*)\x00([0-9]+):.*$/\2:\3:${rule}/; ${skip:+\\#${skip}#d}")" || status=$?
  if ((status > 1)); then
    echo "check-secrets: scan error in rule ${rule}" >&2
    exit 2
  fi
  record "$out"
}

# --- credentials -----------------------------------------------------------------------------------
scan pem-private-key '-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY'
scan aws-access-key '(?<![A-Za-z0-9])(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}(?![A-Za-z0-9])'
scan aws-secret-key '(?i)aws.{0,20}secret.{0,24}[=:]\s*["'\'']?[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+])'
scan github-token '(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})'
scan slack-token '(?<![A-Za-z0-9])(?:xox[abceoprs]-[A-Za-z0-9-]{10,}|xapp-[0-9]-[A-Za-z0-9-]{10,})|hooks\.slack\.com/services/T[A-Za-z0-9]+/'
scan google-credential '(?<![A-Za-z0-9])(?:AIza[0-9A-Za-z_-]{35}|GOCSPX-[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z_-]{20,})'
scan stripe-key '(?<![A-Za-z0-9])(?:[srp]k_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9+/]{24,})'
scan sendgrid-key '(?<![A-Za-z0-9])SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{32,}'
scan cloudflare-token '(?<![A-Za-z0-9])cf(?:k|ut|at)_[A-Za-z0-9]{40,}|(?<![A-Za-z0-9])v1\.0-[0-9a-f]{24}-[0-9a-f]{100,}|(?i:(?:cloudflare|(?<![a-z])cf)[a-z_-]{0,24}(?:token|key))["'\'']?\s*[:=]\s*["'\'']?(?=[A-Za-z_-]*[0-9])[A-Za-z0-9_-]{37,45}(?![A-Za-z0-9_-])'
scan npm-token '(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])|:_authToken=(?=[A-Za-z0-9])[^\s"'\'']{8,}'
scan anthropic-key '(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{20,}'
scan openai-key '(?<![A-Za-z0-9])sk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{32,})'
scan jwt '(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{10,}'
scan waggle-api-key '(?<![A-Za-z0-9])wgk_[a-z]{2,8}_[0-9a-z]{8}_[0-9A-Za-z]{32}' # V3 §4.1
scan azure-storage-key '(?i)AccountKey=[A-Za-z0-9+/]{8,}'
scan azure-sas '(?i)SharedAccessSignature=(?=[A-Za-z0-9])[^\s"'\'']{8,}|(?<![a-z0-9_])sig=(?=[^&\s"'\'']*[0-9%])[A-Za-z0-9%+/_-]{32,}'

# A whole-password ${VAR} or <name> is a placeholder; ${VAR} with a default (:- = ?? ||) is an inline password.
CONNECTION_STRING='(?i)(?<![a-z0-9])[a-z][a-z0-9+.-]*://(?:\$\{[^}]*\}|[^\s:/@"'\''`$\[\]\\{}])*:(?!\$\{(?![^}]*(?::?[-=]|\?\?|\|\|))[^}]+\}@)(?!<[\w -]+>@)(?:\$\{[^}]*\}|[^\s/@"'\''`\[\]\\{}])+@|(?:host|server|data source)=[^;\s]+;[^\n]*(?:password|pwd)=(?![$<{;\s"'\''])[^;\s"'\'']+'
scan connection-string-password "$CONNECTION_STRING" '^docs/'
# docs/ may show the throwaway local URL whose password is just the user name. Code may not.
if [[ -d docs ]]; then
  SCOPE=docs scan connection-string-password '(?i)(?!postgres(?:ql)?://([a-z0-9_]+):\1@(?:127\.0\.0\.1|localhost)[:/])'"$CONNECTION_STRING"
fi

# --- tenant and infrastructure identifiers ---------------------------------------------------------
# Allowed literals: the nil UUID and 01940000-0000-7xxx-[89ab]xxx-xxxxxxxxxxxx.
scan literal-uuid '(?i)(?!0{8}-0{4}-0{4}-0{4}-0{12})(?!01940000-0000-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' '^pnpm-lock\.yaml:'
scan cloud-resource-name '(?i)[a-z0-9]\.(?:(?:blob|queue|table|file|dfs|web)\.core\.windows\.net|(?:[a-z]+\.)?r2\.cloudflarestorage\.com|postgres\.database\.azure\.com|azurecr\.io|vault\.azure\.net)(?![\w-])'
scan zone-or-account-id '(?i)(?:zone|account|namespace)[\s_-]{0,3}id.{0,40}?(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])|(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f]).{0,40}?(?:zone|account|namespace)[\s_-]{0,3}id|(?:zones|accounts|namespaces)/[0-9a-f]{32}(?![0-9a-f])'

# --- environment files -----------------------------------------------------------------------------
record "$(find . \( -name .git -o -name node_modules -o -name .next -o -name '.next-*' -o -name coverage -o -name dist \) -prune \
  -o ! -type d \( -name '.env*' -o -name '.dev.vars*' \) ! -name '*.example' -print |
  sed -E 's/^\.\///; s/$/:1:env-file/')"

# --- real hostnames --------------------------------------------------------------------------------
# Exact hosts only: a sub-domain or look-alike of an allowed host is still a finding.
ALLOWED_HOSTS='registry\.npmjs\.org|(?:www\.)?npmjs\.com|github\.com|ghcr\.io|nodejs\.org|nextjs\.org|pnpm\.io'
ALLOWED_HOSTS+='|spdx\.org|(?:www\.)?apache\.org|(?:www\.)?mozilla\.org|(?:www\.)?opensource\.org|scripts\.sil\.org|openfontlicense\.org'
ALLOWED_HOSTS+='|json-schema\.org|(?:www\.)?schemastore\.org|json\.schemastore\.org|(?:www\.)?w3\.org|(?:www\.)?rfc-editor\.org|schema\.management\.azure\.com'
ALLOWED_HOSTS+='|api\.cloudflare\.com' # edge KV REST API (V3 §9.3 EdgePublisherPort)
HOST_START='(?<![\w-])(?<![\w-]\.)(?!(?:'"$ALLOWED_HOSTS"')(?![\w-]|\.\w))(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+'
HOST_END='(?![\w-]|\.\w)'
ANY_TLD='(?!(?:invalid|localhost|localdomain|test|example|local|internal)(?![\w-]))(?:xn--[a-z0-9-]+|[a-z]{2,24})'
# TLDs that never read as a property, column or file name when quoted; .id, .name, .sh and .md do.
QUOTED_TLD='(?:com|org|net|io|dev|ai|co|app|edu|gov|mil|info|biz|cloud|tech|xyz|us|uk|eu|ca|de|fr|jp|au|nl|me|tv|gg|ly)'
QUOTE='["'\''`]'
LOCK_AND_DOCS='^(pnpm-lock\.yaml:|docs/)' # docs/ quotes the ban list and is exempt from this rule alone
CODE_FILES=(--exclude='*.ts' --exclude='*.tsx' --exclude='*.js' --exclude='*.jsx' --exclude='*.mjs' --exclude='*.cjs'
  --exclude='*.sql' --exclude='*.sh' --exclude='*.css' --exclude='*.bicep' --exclude='*.py')

scan real-hostname '(?i)(?<![a-z0-9])[a-z][a-z0-9+.-]*://(?:[^\s/@"'\''`]*@)?(?:[^\s/@"'\''`]*[^\w\s/@"'\''`-]\.)?'"$HOST_START$ANY_TLD$HOST_END" "$LOCK_AND_DOCS"
# ARM/Bicep resource type strings are not hostnames; skip only canonical resource-type tokens in *.bicep Rule 2.
BICEP_MICROSOFT_APP_SKIP="^[ \\t]*resource[ \\t]+[A-Za-z_][A-Za-z0-9_]*[ \\t]+'(?-i:Microsoft\\.App)/[A-Za-z][A-Za-z0-9]*(?:/[A-Za-z][A-Za-z0-9]*)*@20\\d\\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])(?:-preview)?'(?=[ \\t]+(?:existing[ \\t]+)?=)(*SKIP)(*FAIL)"
RULE2_REAL_HOSTNAME="${QUOTE}(?://|\\*\\.)?${HOST_START}${QUOTED_TLD}\\.?(?::[0-9]+)?(?:[/?#][^\"'\`]*)?${QUOTE}"
scan real-hostname "(?i)${RULE2_REAL_HOSTNAME}" "$LOCK_AND_DOCS" --exclude='*.bicep'
scan real-hostname "(?im)${BICEP_MICROSOFT_APP_SKIP}|${RULE2_REAL_HOSTNAME}" "$LOCK_AND_DOCS" --include='*.bicep'
scan real-hostname "(?i)(?:host|hostname|domain|origin|url|endpoint)${QUOTE}?\\s*[:=]\\s*${QUOTE}${HOST_START}${ANY_TLD}(?::[0-9]+)?(?:/[^\"'\`]*)?${QUOTE}" "$LOCK_AND_DOCS"
# Unquoted: .com/.edu/.gov/.mil are never property names; the wider list is safe outside code only.
scan real-hostname "(?i)${HOST_START}(?:com|edu|gov|mil)${HOST_END}" "$LOCK_AND_DOCS"
scan real-hostname "(?i)${HOST_START}${QUOTED_TLD}${HOST_END}" "$LOCK_AND_DOCS" "${CODE_FILES[@]}"

if [[ -n "$FINDINGS" ]]; then
  printf '%s' "$FINDINGS" | sort -u
  echo "check-secrets: FAILED" >&2
  exit 1
fi
echo "check-secrets: ok"
