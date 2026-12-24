#!/usr/bin/env bash
# Builds the signed Mac app of one release into release-publish/. It uploads nothing.
# kitshn runs it on a Mac of the owner (kitshn.recipe.ts), and .github/workflows/fork-release-mac.yml
# runs it on a GitHub runner. See docs/fork/operations.md "Mac app".
# Usage, in a clean checkout of the commit: scripts/fork-mac-build.sh <commit sha> <release tag>
# Env: CSC_LINK, CSC_KEY_PASSWORD.
# Exit 75: not on this Mac, so the next Mac or GitHub builds it. A failed build also ends with 75,
# because a Mac of the owner can fail for reasons of its own. The GitHub runner decides then.
# The log can be public, so it gets only short lines without the home folder.
set -euo pipefail

sha="${1:?commit sha}" tag="${2:?release tag}"
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$tag" =~ ^v([0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9]{8}\.[0-9]+)$ ]] || {
  echo "Not a commit and a nightly tag." >&2
  exit 2
}
version="${BASH_REMATCH[1]}"
[[ "$(git rev-parse HEAD)" == "$sha" && -z "$(git status --porcelain)" ]] || {
  echo "Run this in a clean checkout of $sha: it changes the package versions." >&2
  exit 2
}
# The kitshn service of a Mac starts with the bare system PATH.
export PATH="$PATH:/opt/homebrew/bin"

unfit() {
  echo "Not on this Mac: $1." >&2
  exit 75
}
[[ "$(uname -sm)" == "Darwin arm64" ]] || unfit "it has no Apple silicon"
# A closed lid on battery sleeps in the middle of the build.
[[ "$(pmset -g ps)" != *"Battery Power"* ]] || unfit "it runs on battery"
for tool in node pnpm cargo; do
  command -v "$tool" >/dev/null || unfit "$tool is missing"
done
sdk="$(xcrun --show-sdk-version 2>/dev/null || true)"
((${sdk%%.*} + 0 >= 26)) || unfit "the macOS 26 SDK is missing"
[[ -n "${CSC_LINK:-}" && -n "${CSC_KEY_PASSWORD:-}" ]] || unfit "the signing certificate is missing"

work="$(mktemp -d)"
# electron-builder leaves a keychain of its own at the top of the user's search list.
keychains=()
while IFS= read -r line; do
  line="${line#*\"}"
  keychains+=("${line%\"}")
done < <(security list-keychains -d user)
cleanup() {
  rm -rf "$work"
  ((${#keychains[@]} == 0)) || security list-keychains -d user -s "${keychains[@]}"
}
trap cleanup EXIT
# electron-builder signs only with a certificate that this Mac trusts.
/usr/bin/openssl pkcs12 -in <(printf '%s' "$CSC_LINK" | base64 --decode) -nokeys -clcerts \
  -passin env:CSC_KEY_PASSWORD -out "$work/fork.pem" 2>/dev/null || unfit "the signing certificate does not open"
security verify-cert -c "$work/fork.pem" -p codeSign -L -q >/dev/null 2>&1 ||
  unfit "it does not trust the signing certificate"
# Only the signing step gets the certificate, not the install scripts of the packages.
link="$CSC_LINK" password="$CSC_KEY_PASSWORD"
unset CSC_LINK CSC_KEY_PASSWORD

step() {
  local name="$1" start=$SECONDS
  shift
  if ! "$@" >"$work/step.log" 2>&1 </dev/null; then
    echo "::error::Failed: $name. The log has its last lines." >&2
    tail -n 60 "$work/step.log" | sed "s|$HOME|~|g" >&2
    exit 75
  fi
  echo "$name: $((SECONDS - start))s"
}

build_app() {
  CSC_LINK="$link" CSC_KEY_PASSWORD="$password" \
    T3CODE_DESKTOP_UPDATE_REPOSITORY=Yarden-zamir/t3code T3CODE_DESKTOP_MAC_SELF_SIGNED=true \
    vp run dist:desktop:artifact --platform mac --target dmg --arch arm64 \
    --build-version "$version" --skip-build --signed
}

# `step` calls these behind `if`, where bash ignores `set -e`, so every command needs its own &&.
verify_app() {
  test -s release/nightly-mac.yml &&
    ditto -x -k release/*-arm64.zip "$work/app" &&
    codesign --verify --deep --strict "$work"/app/*.app &&
    [[ "$(codesign -dvv "$work"/app/*.app 2>&1)" == *"Authority=Yarden Zamir T3 Fork"* ]]
}

step "Install packages" env CI=1 pnpm install --frozen-lockfile "--filter=t3..." \
  "--filter=@t3tools/web..." "--filter=@t3tools/desktop..." "--filter=@t3tools/scripts..."
export PATH="$PWD/node_modules/.bin:$PATH"
step "Set the version" node scripts/update-release-package-versions.ts "$version"
step "Build the JS bundle" vp run build:desktop
step "Build and sign the app" build_app
step "Verify the signature" verify_app
mkdir release-publish
mv release/*.dmg release/*.zip release/*.blockmap release/nightly-mac.yml release-publish/
