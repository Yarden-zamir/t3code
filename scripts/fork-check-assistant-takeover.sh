#!/usr/bin/env bash
# Checks that the assistant panel starts the Nitro app once: after a cold start of the panel, the main
# window has to take over the panel's JavaScript. See docs/fork/operations.md "Check the takeover".
#
# Usage: scripts/fork-check-assistant-takeover.sh <serial of an unlocked emulator with T3 Nitro as its assistant>
set -euo pipefail

serial="${1:?"Usage: $0 <serial>"}"
package=com.yardenzamir.t3code.nitro
sdk="${ANDROID_HOME:?ANDROID_HOME must point to the Android SDK.}"
on_device() { "$sdk/platform-tools/adb" -s "$serial" "$@" </dev/null; }
log() { on_device logcat -d -s T3Assistant:I AndroidRuntime:E; }
fail() {
  echo "$1" >&2
  log | tail -20 >&2
  exit 1
}

on_device shell cmd role get-role-holders android.app.role.ASSISTANT | grep -qx "$package" ||
  fail "$package is not the digital assistant app."
on_device shell am force-stop "$package"
sleep 1
on_device logcat -c
on_device shell input keyevent KEYCODE_ASSIST
sleep 6
log | grep -q "panel shown after .* cold" || fail "The panel did not appear after a cold start."
process="$(on_device shell pidof "$package")"

on_device shell am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER \
  -n "$package/com.t3tools.nitrotrial.MainActivity" >/dev/null
sleep 6
[[ "$(on_device shell pidof "$package")" == "$process" ]] || fail "The app started a second process."
log | grep -q "main window took over" || fail "The main window did not take over."
starts="$(log | grep -c "JavaScript started" || true)"
[[ "$starts" == 1 ]] || fail "JavaScript started $starts times by the panel."
log | grep -q "FATAL" && fail "The app crashed."
on_device shell dumpsys activity activities | grep -q "ResumedActivity.*MainActivity" ||
  fail "The main window is not in front."
on_device shell input keyevent KEYCODE_HOME
sleep 1
on_device shell input keyevent KEYCODE_ASSIST
sleep 3
log | grep -q "panel shown after .* warm" || fail "The next panel did not use the running app."
on_device shell input keyevent KEYCODE_BACK
log | grep "panel shown"
echo "The app started once, and both windows used it."
