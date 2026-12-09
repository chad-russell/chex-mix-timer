#!/usr/bin/env bash
# Does this event change what goes into the published images?
#
# Prints "true" or "false" on stdout (diagnostics on stderr). Used by
# build-and-publish.yml so that a docs- or tooling-only change does not
# rebuild identical images — which would make bees restart the app
# overnight for nothing.
#
# The rule is inverted on purpose: everything feeds the images EXCEPT a
# short list. A kind of file nobody has thought of yet therefore counts as
# an input, not as "safe to ignore". And whenever this script cannot tell
# (force-push, missing base, shallow checkout) it says true: a wrongly
# skipped publish is much worse than a needless one.
#
# Env: GITHUB_EVENT_NAME (push | pull_request), GITHUB_EVENT_BEFORE (push),
#      GITHUB_BASE_REF (pull_request). Needs full history checked out.
set -u

# Not inputs: prose, the test suites, the workflow machinery, and the
# state of AI coding tools. (The build-and-publish workflow itself is an
# input: a change there should be exercised end to end once.)
noninput='(^README\.md$|^AGENTS\.md$|^LICENSE$|^\.gitignore$|^\.github/|^e2e/|^server/test/|^\.crush/|^pnpm-lock\.yaml$|^ios/)'
workflow='.github/workflows/build-and-publish.yml'

say() { echo "$1"; exit 0; }

if [ "${GITHUB_EVENT_NAME:-}" = "pull_request" ]; then
  base="${GITHUB_BASE_REF:-main}"
  git fetch --quiet origin "$base" 2>/dev/null || say true
  # What this branch changed since it diverged from its base.
  range="origin/${base}...HEAD"
else
  before="${GITHUB_EVENT_BEFORE:-}"
  zeros=0000000000000000000000000000000000000000
  if [ -z "$before" ] || [ "$before" = "$zeros" ] || ! git cat-file -e "${before}^{commit}" 2>/dev/null; then
    echo "image-inputs-changed: no usable base commit; assuming inputs changed" >&2
    say true
  fi
  range="${before}..HEAD"
fi

if ! changed="$(git diff --name-only "$range" 2>/dev/null)"; then
  echo "image-inputs-changed: cannot diff ${range}; assuming inputs changed" >&2
  say true
fi

echo "image-inputs-changed: files changed since ${range}:" >&2
echo "${changed}" | sed 's/^/  /' >&2

relevant="$(echo "${changed}" | grep -v -E "$noninput"; echo "${changed}" | grep -x "$workflow")"
if [ -n "${relevant}" ]; then
  echo "image-inputs-changed: image inputs:" >&2
  echo "${relevant}" | sed 's/^/  /' >&2
  say true
fi
say false
