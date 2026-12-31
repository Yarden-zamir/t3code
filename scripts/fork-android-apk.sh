#!/usr/bin/env bash
# Signs an Android APK with the fork key. .github/workflows/fork-android-publish.yml runs it for the
# APK that scripts/fork-android-nitro-apk.sh built. See docs/fork/operations.md "Nitro APK build".
#
# Usage:
#   scripts/fork-android-apk.sh sign <unsigned.apk> <signed.apk>
#     Needs ANDROID_HOME, ANDROID_KEYSTORE (path), ANDROID_KEYSTORE_PASSWORD and ANDROID_KEY_ALIAS.
set -euo pipefail

if [[ "${1:-}" != sign ]]; then
  echo "Usage: scripts/fork-android-apk.sh sign <unsigned.apk> <signed.apk>" >&2
  exit 2
fi
: "${ANDROID_HOME:?ANDROID_HOME must point to the Android SDK.}"
absolute() { echo "$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"; }
build_tools="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"

input="${2:?Usage: scripts/fork-android-apk.sh sign <unsigned.apk> <signed.apk>}"
output="$(absolute "${3:?Usage: scripts/fork-android-apk.sh sign <unsigned.apk> <signed.apk>}")"
: "${ANDROID_KEYSTORE:?ANDROID_KEYSTORE must be the path of the signing keystore.}"
: "${ANDROID_KEYSTORE_PASSWORD:?ANDROID_KEYSTORE_PASSWORD must be set.}"
: "${ANDROID_KEY_ALIAS:?ANDROID_KEY_ALIAS must be set.}"
test -s "$ANDROID_KEYSTORE" || { echo "Keystore $ANDROID_KEYSTORE is missing or empty." >&2; exit 1; }
"$build_tools/apksigner" sign \
  --ks "$ANDROID_KEYSTORE" --ks-key-alias "$ANDROID_KEY_ALIAS" \
  --ks-pass env:ANDROID_KEYSTORE_PASSWORD --key-pass env:ANDROID_KEYSTORE_PASSWORD \
  --v4-signing-enabled false \
  --out "$output" "$input"
"$build_tools/apksigner" verify --print-certs "$output" | grep -m1 "certificate DN"
