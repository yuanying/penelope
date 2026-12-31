#!/usr/bin/env bash
#
# Decides a release made without a person (weekly-release.yml). The next
# patch version is released only when every commit since the latest vX.Y.Z
# tag, merge commits aside, is a bot's (Renovate's or the vulnerability
# responder's), they changed something that goes into a release, and the
# pinned sandbox base includes the checkout's base inputs.
# Anything a person wrote is left to a tag pushed by hand.
#
#   .github/scripts/plan-release.sh [--vuln-fix] [repository]
#
# The weekly run calls it bare. --vuln-fix is for the run that starts when a
# pull request of the vulnerability responder's is merged: the tag says it is
# a vulnerability fix, and when the release is held back, the reason, the
# commits that held it and the commands to release by hand go to
# $GITHUB_STEP_SUMMARY.
#
# Prints the reason. When $GITHUB_OUTPUT is set, writes `version` (empty when
# nothing is released) and `message`, the annotation for the tag.
#
# What does not go into a release is matched by RELEASE_IGNORE, an extended
# regular expression over the paths `git diff --name-only` prints. Workflows,
# the Renovate config, documentation and deploy/ (the Kubernetes example and
# the migrate manifests, which go into no image) change nothing a user runs.

set -euo pipefail

# Renovate, and the vulnerability responder (the GitHub App
# fraction-vuln-responder, whose pull requests raise a dependency or the base
# image to fix a vulnerability).
bots="renovate[bot]
fraction-vuln-responder[bot]"
ignore="${RELEASE_IGNORE:-^(\.github/|renovate\.json$|docs/|deploy/|.*\.md$)}"

trigger=weekly
if [[ "${1:-}" == "--vuln-fix" ]]; then
  trigger=vuln-fix
  shift
fi

scripts="$(cd "$(dirname "$0")" && pwd)"
cd "${1:-.}"

output() {
  if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
    printf '%s\n' "$@" >> "${GITHUB_OUTPUT}"
  fi
}

summary() {
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    printf '%s\n' "$@" >> "${GITHUB_STEP_SUMMARY}"
  fi
}

no_release() {
  echo "no release: $1"
  output "version="
  summary "## No automatic release ($trigger)" "" "Reason: $1" ""
}

next_version() {
  local major minor patch
  IFS=. read -r major minor patch <<< "${tag#v}"
  echo "v${major}.${minor}.$((patch + 1))"
}

tag="$(git tag --list --merged HEAD 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -n 1 || true)"
if [[ -z "${tag}" ]]; then
  no_release "no vX.Y.Z tag is reachable from HEAD"
  exit 0
fi

authors="$(git log --no-merges --format=%an "${tag}..HEAD" | sort -u)"
if [[ -z "${authors}" ]]; then
  no_release "there are no commits since ${tag}"
  exit 0
fi

others="$(grep -vxF "${bots}" <<< "${authors}" || true)"
version="$(next_version)"
base_issue=""
node "$scripts/sandbox-base.mjs" --check-pin > /dev/null || {
  if [[ $? == 2 ]]; then
    base_issue="sandbox base inputs differ from those of the pinned image"
  else
    base_issue="could not verify the pinned sandbox base and its inputs on both platforms"
  fi
}
if [[ -n "$base_issue" || -n "$others" ]]; then
  if [[ -n "$base_issue" ]]; then
    no_release "$base_issue"
    summary "Check the pinned index and its labels. For pending changes, publish the sandbox base from main and pin the verified digest in a PR (docs/sandbox-base.md)." "" \
      "If you release other fixes first, do not claim unapplied sandbox changes in the tag or release notes." ""
  else
    no_release "commits since ${tag} by $(paste -sd, - <<< "${others}") are left to a release by hand"
  fi
  if [[ -n "$others" ]]; then
    held="$(git log --no-merges --reverse --format='%h%x09%an%x09%s' "${tag}..HEAD" \
      | awk -F '\t' 'NR == FNR { bot[$0] = 1; next } !($2 in bot) { printf "- `%s` %s (%s)\n", $1, $3, $2 }' \
        <(printf '%s\n' "${bots}") -)"
    summary "### Commits since ${tag} that are not a bot's" "" "${held}" ""
  fi
  summary "### To release by hand" "" \
    "Check what changed, write it in the tag's message and push the tag (raise the version to fit the change)." "" \
    '```sh' \
    "git fetch origin --tags" \
    "git tag -a ${version} -m \"${version}: <what changed>\" $(git rev-parse HEAD)" \
    "git push origin refs/tags/${version}" \
    '```' ""
  exit 0
fi

changed="$(git diff --name-only "${tag}" HEAD | grep -vE "${ignore}" || true)"
if [[ -z "${changed}" ]]; then
  no_release "the bots' commits since ${tag} change nothing that is released"
  exit 0
fi

# A run started again after a newer release finds that release's tag beyond
# its HEAD: the version is taken, and releasing it would push images over
# the ones that tag names. The checkout has every tag; origin is asked too,
# for one pushed since. Not reaching origin tells nothing either way, so the
# plan fails then (ls-remote exits 2 only when no ref matches).
tagged=false
if git rev-parse --quiet --verify "refs/tags/${version}" > /dev/null; then
  tagged=true
elif git remote get-url origin > /dev/null 2>&1; then
  status=0
  git ls-remote --exit-code --tags origin "refs/tags/${version}" > /dev/null || status=$?
  case "${status}" in
    0) tagged=true ;;
    2) ;;
    *)
      echo "error: could not ask origin whether ${version} is tagged (git ls-remote exited ${status})" >&2
      exit 1
      ;;
  esac
fi
if [[ "${tagged}" == "true" ]]; then
  no_release "${version} is already tagged, on a commit HEAD does not reach"
  exit 0
fi
subjects="$(git log --no-merges --reverse --format='- %s' "${tag}..HEAD")"
if [[ "${trigger}" == "vuln-fix" ]]; then
  title="vulnerability fix, released as soon as the vulnerability responder's pull request was merged"
else
  title="dependency updates, released weekly as the commits are bots' alone"
fi

echo "release ${version}: the bots' commits since ${tag} change $(paste -sd, - <<< "${changed}")"
delimiter="EOF-$$-${RANDOM}"
output "version=${version}" \
  "message<<${delimiter}" \
  "${version}: ${title}" \
  "" \
  "${subjects}" \
  "${delimiter}"
