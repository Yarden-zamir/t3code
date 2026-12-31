#!/usr/bin/env bash
# Builds the fork's Nitro APK (apps/mobile-nitro) with Gradle: arm64 only, with a package of its own,
# so it installs beside upstream's Nitro app. Gradle signs it with the
# debug key; `scripts/fork-android-apk.sh sign` replaces that signature with the fork key.
# .github/workflows/fork-android-nitro.yml builds, and fork-android-publish.yml signs. See docs/fork/operations.md "Nitro APK build".
#
# Usage:
#   scripts/fork-android-nitro-apk.sh build <unsigned.apk>
#     Needs ANDROID_HOME, JDK 17, Bun and T3CODE_MOBILE_VERSION, a fork release version. Its last
#     number is the version code. Set T3CODE_ANDROID_GOOGLE_SERVICES_FILE to a google-services.json
#     for push. A file that does not name the package is left out, and the APK has no push.
set -euo pipefail

usage="Usage: scripts/fork-android-nitro-apk.sh build <unsigned.apk>"
if [[ "${1:-}" != build || -z "${2:-}" ]]; then
  echo "$usage" >&2
  exit 2
fi
: "${ANDROID_HOME:?ANDROID_HOME must point to the Android SDK.}"
: "${T3CODE_MOBILE_VERSION:?T3CODE_MOBILE_VERSION must be set, for example the fork release version.}"
output="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
package=com.yardenzamir.t3code.nitro
# Fork Release makes this number from its run number, so it grows with each release, also when the
# version before it changes. Android allows at most 2100000000.
version_code="${T3CODE_MOBILE_VERSION##*.}"
if [[ ! "$T3CODE_MOBILE_VERSION" =~ -nightly\.[0-9]{8}\.[1-9][0-9]{0,9}$ ]] || ((version_code > 2100000000)); then
  echo "T3CODE_MOBILE_VERSION must be a fork release version such as 0.1.19-nightly.20261230.9350000, with a last number of at most 2100000000." >&2
  exit 1
fi
services="${T3CODE_ANDROID_GOOGLE_SERVICES_FILE:-}"
[[ -z "$services" ]] || services="$(cd "$(dirname "$services")" && pwd)/$(basename "$services")"

cd "$(dirname "$0")/../apps/mobile-nitro"
firebase=android/app/google-services.json
if [[ -e "$firebase" ]]; then
  echo "apps/mobile-nitro/$firebase exists, and this build would replace it. Move it away, and name it in T3CODE_ANDROID_GOOGLE_SERVICES_FILE." >&2
  exit 1
fi
if [[ -z "$services" ]]; then
  echo "::warning title=No push::There is no Firebase config, so the APK has no push notifications."
elif jq -e --arg package "$package" \
  'any(.client[]; .client_info.android_client_info.package_name == $package)' "$services" >/dev/null; then
  trap 'rm -f "$firebase"' EXIT
  cp "$services" "$firebase"
else
  echo "::warning title=No push::The Firebase config has no entry for ${package}, so the APK has no push notifications."
fi

vp run prepare:native
(cd android && ./gradlew :app:assembleRelease --no-daemon --build-cache \
  -PnitroUIAbis=arm64-v8a \
  -PnitroApplicationId="$package" \
  -PnitroVersionCode="$version_code" \
  -PnitroVersionName="$T3CODE_MOBILE_VERSION")
cp android/app/build/outputs/apk/release/app-release.apk "$output"

badging="$("$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/aapt2" dump badging "$output")"
grep -E "^(package|application-label|native-code):" <<<"$badging"
grep -q "^package: name='${package}' versionCode='${version_code}'" <<<"$badging"
grep -qx "native-code: 'arm64-v8a'" <<<"$badging"
