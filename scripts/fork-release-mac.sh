#!/usr/bin/env bash
# Builds the signed Mac app of one release into release-publish/. It uploads nothing.
# kitshn runs it on a Mac of the owner (kitshn.recipe.ts), and .github/workflows/fork-release-mac.yml
# runs it on a GitHub runner. See docs/fork/operations.md "Mac app".
# Usage, in a clean checkout of the commit: scripts/fork-release-mac.sh <commit sha> <release tag>
# Env: CSC_LINK, CSC_KEY_PASSWORD.
# Exit 75: not on this Mac, so the next Mac or GitHub builds it. A failed build also ends with 75,
# because a Mac of the owner can fail for reasons of its own. The GitHub runner decides then.
# The log can be public, so it gets only short lines without the home folder.
set -euo pipefail

sha="${1:?commit sha}" tag="${2:?release tag}"
if [[ "$tag" =~ ^v([0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9]{8}\.[1-9][0-9]*0000)$ ]]; then
  version="${BASH_REMATCH[1]}"
elif [[ "$tag" =~ ^mac-test-([1-9][0-9]*)(-github)?$ ]]; then
  # A test build is older than every release, so no app updates to it.
  version="0.0.0-nightly.20200101.${BASH_REMATCH[1]}"
else
  version=""
fi
[[ "$sha" =~ ^[0-9a-f]{40}$ && -n "$version" ]] || {
  echo "Not a commit and a release tag." >&2
  exit 2
}
[[ "$(git rev-parse HEAD)" == "$sha" && -z "$(git status --porcelain)" ]] || {
  echo "Run this in a clean checkout of $sha: it changes the package versions." >&2
  exit 2
}
# The kitshn service of a Mac starts with the bare system PATH.
export PATH="$PATH:/opt/homebrew/bin"

# kitshn shows this file as the reason.
tell_kitshn() { [[ -z "${KITSHN_WHY:-}" ]] || echo "$1" >"$KITSHN_WHY" || :; }
unfit() {
  echo "Not on this Mac: $1." >&2
  tell_kitshn "$1"
  exit 75
}
# A second build has other contents under the same names, so it must not replace the files of a
# finished one. GitHub answers 302 for a file of a release and 404 without it.
manifest="$(curl -sI --retry 5 --max-time 20 -o /dev/null -w '%{http_code}' \
  "https://github.com/Yarden-zamir/t3code/releases/download/$tag/nightly-mac.yml" || :)"
case "$manifest" in
  404) ;;
  200 | 302)
    echo "::notice::Nothing to do: the release has its Mac app already."
    # In kitshn, 0 fails because the files are missing, and 75 starts the fallback. 1 only ends the run.
    [[ -n "${KITSHN_TAG:-}" ]] || exit 0
    tell_kitshn "nothing to do, the release has its Mac app already"
    exit 1
    ;;
  *) unfit "GitHub does not say whether the release has its Mac app" ;;
esac
# This test tag proves the fallback: no Mac of the owner takes it. Only kitshn sets KITSHN_TAG.
[[ -z "${KITSHN_TAG:-}" || "$tag" != *-github ]] || unfit "the tag asks for GitHub"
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
# electron-builder leaves a keychain of its own in the user's search list. Take out only that one:
# another program can change the list during the build.
cleanup() {
  rm -rf "$work"
  local list line keychains=() found=""
  list="$(security list-keychains -d user)" || return 0
  while IFS= read -r line; do
    line="${line#*\"}"
    line="${line%\"}"
    case "$line" in
      "") ;;
      "$HOME/Library/Caches/electron-builder/electron-builder-root-certs.keychain") found=1 ;;
      *) keychains+=("$line") ;;
    esac
  done <<<"$list"
  [[ -z "$found" ]] || ((${#keychains[@]} == 0)) || security list-keychains -d user -s "${keychains[@]}"
}
trap cleanup EXIT
# electron-builder signs only with a certificate that this Mac trusts.
/usr/bin/openssl pkcs12 -in <(printf '%s' "$CSC_LINK" | base64 --decode) -nokeys -clcerts \
  -passin env:CSC_KEY_PASSWORD -out "$work/fork.pem" 2>/dev/null || unfit "the signing certificate does not open"
security verify-cert -c "$work/fork.pem" -p codeSign -L -q >/dev/null 2>&1 ||
  unfit "it does not trust the signing certificate"
# The install scripts of the packages never get the certificate. The packaging step installs once
# more by itself, so it finds this vp first.
mkdir "$work/bin"
cat >"$work/bin/vp" <<'VP'
#!/bin/bash
[[ "${1:-}" != install ]] || unset CSC_LINK CSC_KEY_PASSWORD
exec "$FORK_VP" "$@"
VP
chmod +x "$work/bin/vp"
link="$CSC_LINK" password="$CSC_KEY_PASSWORD"
unset CSC_LINK CSC_KEY_PASSWORD

step() {
  local name="$1" start=$SECONDS
  shift
  if ! "$@" >"$work/step.log" 2>&1 </dev/null; then
    echo "::error::Failed: $name. The log has its last lines." >&2
    tail -n 60 "$work/step.log" | sed "s|$HOME|~|g" >&2
    tell_kitshn "the build failed: $name"
    exit 75
  fi
  echo "$name: $((SECONDS - start))s"
}

build_app() {
  CSC_LINK="$link" CSC_KEY_PASSWORD="$password" \
    FORK_VP="$PWD/node_modules/.bin/vp" PATH="$work/bin:$PATH" \
    T3CODE_DESKTOP_UPDATE_REPOSITORY=Yarden-zamir/t3code T3CODE_DESKTOP_MAC_SELF_SIGNED=true \
    node scripts/build-desktop-artifact.ts --platform mac --target dmg --arch arm64 \
    --build-version "$version" --skip-build --signed
}

# `step` calls these behind `if`, where bash ignores `set -e`, so every command needs its own &&.
verify_app() {
  test -s release/nightly-mac.yml &&
    ditto -x -k release/*-arm64.zip "$work/app" &&
    codesign --verify --deep --strict "$work"/app/*.app &&
    [[ "$(codesign -dvv "$work"/app/*.app 2>&1)" == *"Authority=Yarden Zamir T3 Fork"* ]]
}

# Every file by its name, so a missing one fails here and an older one stays out.
collect_files() {
  local name="release/T3-Code-$version-arm64"
  mkdir release-publish &&
    mv "$name".dmg "$name".zip "$name".dmg.blockmap "$name".zip.blockmap release/nightly-mac.yml release-publish/ &&
    grep -q "T3-Code-$version-arm64.zip" release-publish/nightly-mac.yml
}

step "Install packages" env CI=1 pnpm install --frozen-lockfile "--filter=t3..." \
  "--filter=@t3tools/web..." "--filter=@t3tools/desktop..." "--filter=@t3tools/scripts..."
export PATH="$PWD/node_modules/.bin:$PATH"
step "Set the version" node scripts/update-release-package-versions.ts "$version"
step "Build the JS bundle" vp run build:desktop
step "Build and sign the app" build_app
step "Verify the signature" verify_app
step "Collect the files" collect_files
