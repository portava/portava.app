#!/usr/bin/env bash
# Launch the real app entry and require that its process survives without a crash.
#   smoke-app.sh <serial> <apk> <output dir>
set -euo pipefail
adb() { command adb -s "$serial" "$@"; }
serial="$1"; apk="$2"; out="$3"; pkg=com.passporttravelbuddy.app
mkdir -p "$out"
adb install -r "$apk"
adb logcat -c
adb shell am start -W -n "$pkg/.MainActivity" | tee "$out/smoke-launch.txt"
first="$(adb shell pidof "$pkg" | tr -d '\r' || true)"
sleep 30
last="$(adb shell pidof "$pkg" | tr -d '\r' || true)"
adb exec-out screencap -p > "$out/smoke.png" || true
adb logcat -d > "$out/smoke-logcat.txt"
adb uninstall "$pkg" > /dev/null
echo "pid at launch: $first; after 30 s: $last" | tee -a "$out/smoke-launch.txt"
if grep -E 'FATAL EXCEPTION|Fatal signal|JavascriptException' "$out/smoke-logcat.txt"; then echo 'the app crashed' >&2; exit 1; fi
[ -n "$first" ] && [ "$first" = "$last" ] || { echo 'the app process did not survive' >&2; exit 1; }
grep -q 'ReactNativeJS\|Running "main"' "$out/smoke-logcat.txt" || { echo 'JavaScript never started' >&2; exit 1; }
