#!/usr/bin/env bash
# The daemon checks out the deployed recipe. Its mirror also holds the linked repo's branches and tags.
set -euo pipefail
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
sha=$1
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || exit 1
test -n "$(git for-each-ref --count=1 --contains "$sha" refs/heads/ refs/tags/)"

# Keep this checkout under the callback so the daemon removes both on cancellation.
dir=$(mktemp -d .ci-XXXXXXXX)
trap 'rm -rf "$dir"' EXIT
git init --quiet "$dir"
git -C "$dir" fetch --quiet --depth=1 --no-tags "$PWD" "$sha"
git -C "$dir" sparse-checkout set --no-cone '/*' '!/.repos/'
git -C "$dir" checkout --quiet --detach "$sha"
test "$(git -C "$dir" rev-parse HEAD)" = "$sha"
(cd "$dir" && bash scripts/fork-ci-macos.sh)
