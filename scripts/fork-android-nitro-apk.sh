#!/usr/bin/env bash
# Builds the fork's Nitro APK (apps/mobile-nitro) with Gradle: arm64 only, with a package of its own,
# so it installs beside the fork's apps/mobile APK and upstream's Nitro app. Gradle signs it with the
# debug key; `scripts/fork-android-apk.sh sign` replaces that signature with the fork key.
# .github/workflows/fork-android-nitro.yml runs both. See docs/fork/operations.md "Nitro APK build".
#
# Usage:
#   scripts/fork-android-nitro-apk.sh build <unsigned.apk>
#     Needs ANDROID_HOME, JDK 17, Bun, T3CODE_ANDROID_VERSION_CODE (grows with each build) and
#     T3CODE_MOBILE_VERSION. Set T3CODE_ANDROID_GOOGLE_SERVICES_FILE to a google-services.json for
#     push. A file that does not name the package is left out, and the APK has no push.
set -euo pipefail

usage="Usage: scripts/fork-android-nitro-apk.sh build <unsigned.apk>"
if [[ "${1:-}" != build || -z "${2:-}" ]]; then
  echo "$usage" >&2
  exit 2
fi
: "${ANDROID_HOME:?ANDROID_HOME must point to the Android SDK.}"
: "${T3CODE_ANDROID_VERSION_CODE:?T3CODE_ANDROID_VERSION_CODE must be set. Android refuses an update with a lower version code.}"
: "${T3CODE_MOBILE_VERSION:?T3CODE_MOBILE_VERSION must be set, for example the fork release version.}"
output="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
package=com.yardenzamir.t3code.nitro

cd "$(dirname "$0")/../apps/mobile-nitro"
firebase=android/app/google-services.json
trap 'rm -f "$firebase"' EXIT
rm -f "$firebase"
if [[ -n "${T3CODE_ANDROID_GOOGLE_SERVICES_FILE:-}" ]]; then
  if jq -e --arg package "$package" \
    'any(.client[]; .client_info.android_client_info.package_name == $package)' \
    "$T3CODE_ANDROID_GOOGLE_SERVICES_FILE" >/dev/null; then
    cp "$T3CODE_ANDROID_GOOGLE_SERVICES_FILE" "$firebase"
  else
    echo "::warning title=No push::The Firebase config has no entry for ${package}, so the APK has no push notifications."
  fi
fi

vp run prepare:native
(cd android && ./gradlew :app:assembleRelease --no-daemon --build-cache \
  -PnitroUIAbis=arm64-v8a \
  -PnitroApplicationId="$package" \
  -PnitroVersionCode="$T3CODE_ANDROID_VERSION_CODE" \
  -PnitroVersionName="$T3CODE_MOBILE_VERSION")
cp android/app/build/outputs/apk/release/app-release.apk "$output"

badging="$("$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/aapt2" dump badging "$output")"
grep -E "^(package|application-label|native-code):" <<<"$badging"
grep -q "^package: name='${package}' versionCode='${T3CODE_ANDROID_VERSION_CODE}'" <<<"$badging"
grep -qx "native-code: 'arm64-v8a'" <<<"$badging"
