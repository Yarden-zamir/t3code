#!/usr/bin/env bash
# Fork: the macOS checks of a pull request. Fork CI runs on Linux only, and Fork Release builds the
# macOS app only after a merge. A CI Mac runs this file for each pull request of a trusted author
# (the `macos` subscription of kitshn.recipe.ts), and fork-ci-macos.yml runs it when no CI Mac is
# online. See docs/fork/operations.md "CI Macs".
#
# It needs vp, Rust and Xcode 26 (the Apple Speech helper) on the PATH. It builds an unsigned dmg:
# the signature needs the fork certificate, which only Fork Release holds.
set -euo pipefail
cd "$(dirname "$0")/.."

step() {
  echo "::group::$1"
  shift
  "$@"
  echo "::endgroup::"
}

step "Install" vp install
step "Electron runtime" vp run --filter @t3tools/desktop ensure:electron
step "Desktop tests" vp run --filter @t3tools/desktop test
step "Desktop build" vp run build:desktop
step "Preload bundle" node apps/desktop/scripts/verify-preload-bundle.mjs
step "Unsigned dmg" env CSC_IDENTITY_AUTO_DISCOVERY=false T3CODE_DESKTOP_MAC_SELF_SIGNED=true \
  node scripts/build-desktop-artifact.ts --platform mac --target dmg --arch arm64
