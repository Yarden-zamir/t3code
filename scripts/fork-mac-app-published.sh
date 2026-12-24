#!/usr/bin/env bash
# Succeeds when a release already has its Mac app. Two builders can make the app of one release, and
# their files must not mix: nightly-mac.yml holds the checksums of the other files.
# Usage: scripts/fork-mac-app-published.sh <release tag>
# Env: GH_TOKEN, GITHUB_REPOSITORY. Optional: POLL_SECONDS, POLLS.
set -euo pipefail

tag="${1:?release tag}"
for ((poll = 0; ; poll++)); do
  # A release that does not exist yet has no Mac app.
  assets="$(gh release view "$tag" --repo "$GITHUB_REPOSITORY" --json assets --jq '.assets[].name' 2>/dev/null || true)"
  if grep -qx "nightly-mac.yml" <<<"$assets"; then
    echo "$tag already has its Mac app."
    exit 0
  fi
  # nightly-mac.yml goes up last. A disk image alone is an upload that runs now, or one that broke off.
  if ! grep -q -- "-arm64\.dmg$" <<<"$assets" || ((poll >= ${POLLS:-20})); then exit 1; fi
  echo "Another builder uploads the Mac app of $tag. Wait."
  sleep "${POLL_SECONDS:-30}"
done
