#!/usr/bin/env bash
# Builds the signed Mac app of one release on one of the owner's Macs. The job "Mac app through
# kitshn" of .github/workflows/fork-release.yml runs it with `kitshn run --sync`, in a copy of the
# checkout that has no .git and that kitshn deletes. See docs/fork/operations.md "Mac app through kitshn".
# Usage: scripts/fork-mac-build.sh <commit sha> <version>
# Env: CSC_LINK, CSC_KEY_PASSWORD. Input: js-bundle.tgz. Output: release-publish/.
# Exit 75: this Mac cannot build now, so try the next one.
# The caller's log is public, so it gets only short lines without the home folder.
set -euo pipefail

sha="${1:?commit sha}" version="${2:?version}"
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$version" =~ ^[0-9A-Za-z.-]+$ ]] || {
  echo "Not a commit and a version." >&2
  exit 2
}
[[ ! -e .git ]] || {
  echo "Run this only in a copy without .git: it changes the package versions." >&2
  exit 2
}
# The kitshn service of a Mac starts with the bare system PATH.
export PATH="/opt/homebrew/bin:$PATH"

unfit() {
  echo "This Mac cannot build now: $1." >&2
  exit 75
}
[[ "$(uname -sm)" == "Darwin arm64" ]] || unfit "it is no Apple silicon Mac"
# A closed lid on battery sleeps in the middle of the build.
grep -q "AC Power" <<<"$(pmset -g ps)" || unfit "it runs on battery"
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

step() {
  local name="$1" start=$SECONDS
  shift
  if ! "$@" >"$work/step.log" 2>&1 </dev/null; then
    echo "Failed: $name. The last lines:" >&2
    tail -n 60 "$work/step.log" | sed "s|$HOME|~|g" >&2
    exit 1
  fi
  echo "$name: $((SECONDS - start))s"
}

unpack_bundle() {
  tar -xzf js-bundle.tgz -C apps
  local client=apps/server/dist/client
  if [[ -f "$client/vite-manifest.release.json" ]]; then
    mkdir -p "$client/.vite"
    mv "$client/vite-manifest.release.json" "$client/.vite/manifest.json"
  fi
  # The app records its commit with `git rev-parse HEAD`, which needs no more than this.
  git init --quiet
  echo "$sha" >.git/HEAD
}

verify_app() {
  test -s release/nightly-mac.yml
  ditto -x -k release/*-arm64.zip "$work/app"
  codesign --verify --deep --strict "$work"/app/*.app
  grep -q "Authority=Yarden Zamir T3 Fork" <<<"$(codesign -dvv "$work"/app/*.app 2>&1)"
}

# Only the build itself gets the certificate, not the install scripts of the packages.
link="$CSC_LINK" password="$CSC_KEY_PASSWORD"
unset CSC_LINK CSC_KEY_PASSWORD

step "Install packages" env CI=1 pnpm install --frozen-lockfile \
  "--filter=@t3tools/desktop..." "--filter=t3..." "--filter=@t3tools/scripts..."
export PATH="$PWD/node_modules/.bin:$PATH"
step "Unpack the JS bundle" unpack_bundle
step "Set the version" node scripts/update-release-package-versions.ts "$version"
build_app() {
  CSC_LINK="$link" CSC_KEY_PASSWORD="$password" \
    T3CODE_DESKTOP_UPDATE_REPOSITORY=Yarden-zamir/t3code T3CODE_DESKTOP_MAC_SELF_SIGNED=true \
    vp run dist:desktop:artifact --platform mac --target dmg --arch arm64 \
    --build-version "$version" --skip-build --signed
}
step "Build and sign the app" build_app
step "Verify the signature" verify_app
mkdir release-publish
mv release/*.dmg release/*.zip release/*.blockmap release/nightly-mac.yml release-publish/
