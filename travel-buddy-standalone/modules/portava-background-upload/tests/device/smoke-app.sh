#!/usr/bin/env bash
# Launch the real app entry and require that its process survives without a crash.
#   smoke-app.sh <serial> <apk> <output dir>
# On hardware, install the separate QA variant first and use "-" for <apk>.
set -euo pipefail
adb() { command adb -s "$serial" "$@"; }
serial="$1"; apk="$2"; out="$3"
mkdir -p "$out"
if [[ "$apk" == - ]]; then
  pkg=com.passporttravelbuddy.qual.full
  adb shell am force-stop "$pkg"
else
  [[ "$serial" == emulator-* ]] || { echo 'Use the preinstalled QA variant on hardware' >&2; exit 1; }
  pkg=com.passporttravelbuddy.app
  adb install -r "$apk"
  trap 'adb uninstall "$pkg" >/dev/null' EXIT
fi
app_uid="$(adb shell pm list packages -U "$pkg" | tr -d '\r' | awk -v p="package:$pkg" '$1==p {sub(/^uid:/,"",$2);print $2}')"
[[ "$app_uid" =~ ^[0-9]+$ ]] || { echo "Package $pkg not installed" >&2; exit 1; }
since="$(adb shell date +%s | tr -d '\r')"
adb shell am start -W -n "$pkg/com.passporttravelbuddy.app.MainActivity" | tee "$out/smoke-launch.txt"
first="$(adb shell pidof "$pkg" | tr -d '\r' || true)"
sleep 30
last="$(adb shell pidof "$pkg" | tr -d '\r' || true)"
if [[ "$apk" != - ]]; then adb exec-out screencap -p > "$out/smoke.png" || true; fi
adb logcat --uid="$app_uid" -T "$since.000" -d > "$out/smoke-logcat.txt"
echo "pid at launch: $first; after 30 s: $last" | tee -a "$out/smoke-launch.txt"
if grep -E 'FATAL EXCEPTION|Fatal signal|JavascriptException' "$out/smoke-logcat.txt"; then echo 'the app crashed' >&2; exit 1; fi
[ -n "$first" ] && [ "$first" = "$last" ] || { echo 'the app process did not survive' >&2; exit 1; }
grep -q 'ReactNativeJS\|Running "main"' "$out/smoke-logcat.txt" || { echo 'JavaScript never started' >&2; exit 1; }
