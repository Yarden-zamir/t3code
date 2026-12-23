#!/usr/bin/env bash
# The CI Macs and the GitHub fallback both build an unsigned arm64 disk image.
set -euo pipefail
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
export CSC_IDENTITY_AUTO_DISCOVERY=false T3CODE_DESKTOP_SIGNED=false

vp install --frozen-lockfile
vp run --filter @t3tools/desktop ensure:electron
vp run --filter @t3tools/desktop test --maxWorkers=2
vp run build:desktop
node apps/desktop/scripts/verify-preload-bundle.mjs
vp run dist:desktop:dmg:arm64 --skip-build
