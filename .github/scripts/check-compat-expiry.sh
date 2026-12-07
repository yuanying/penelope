#!/usr/bin/env bash
#
# Fails when a compatibility branch has outlived its version (ADR-0109).
#
#   .github/scripts/check-compat-expiry.sh [repository]
#
# A branch, check or rewrite kept for a counterpart of another version
# carries a mark, in a comment of whatever language it is written in:
#
#   compat(until: v0.35.0): <what it is for, and for the app or records on
#   disk, what tells that the counterpart is new>
#
# The version is the next minor after the release the branch goes into. When
# the latest vX.Y.Z tag has reached it, the mark has expired: remove the
# branch, or write why it stays and raise the version. A mark that cannot be
# read fails too, as it would never expire.
#
# Every tracked file is searched but this script, its test and AGENTS.md,
# which show the mark without being one.

set -euo pipefail

cd "${1:-.}"

latest="$(git tag --list 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -n 1 || true)"
if [[ -z "${latest}" ]]; then
  echo "error: no vX.Y.Z tag; fetch the tags to check the compat marks" >&2
  exit 1
fi

mark='(^|[^A-Za-z0-9_])compat\('
valid='(^|[^A-Za-z0-9_])compat\(until: (v[0-9]+\.[0-9]+\.[0-9]+)\): [^[:space:]]'

failed=0
while IFS= read -r hit; do
  # path:line:text
  where="${hit%%:*}:$(cut -d: -f2 <<< "${hit}")"
  text="$(cut -d: -f3- <<< "${hit}")"
  if [[ ! "${text}" =~ ${valid} ]]; then
    echo "${where}: unreadable compat mark (want \`compat(until: vX.Y.Z): <why>\`): ${text}"
    failed=1
    continue
  fi
  until="${BASH_REMATCH[2]}"
  if [[ "$(printf '%s\n' "${until}" "${latest}" | sort -V | head -n 1)" == "${until}" ]]; then
    echo "${where}: compat expired, ${latest} is released (until ${until}): ${text}"
    failed=1
  fi
done < <(git grep -I -n -E "${mark}" -- . \
  ':!.github/scripts/check-compat-expiry.sh' \
  ':!.github/scripts/check-compat-expiry.test.mjs' \
  ':!AGENTS.md' || true)

if [[ "${failed}" -ne 0 ]]; then
  echo "Remove the expired branches, or write why each stays and raise its version (ADR-0109)."
  exit 1
fi
echo "compat marks: none has expired at ${latest}"
