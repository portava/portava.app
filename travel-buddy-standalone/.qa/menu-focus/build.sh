#!/bin/sh
# Bundle the menu focus fixture. Usage: sh .qa/menu-focus/build.sh <ios|android> <output-directory>
set -e
cd "$(dirname "$0")/../.."
platform=$1; out=$2
[ -n "$platform" ] && [ -n "$out" ] || { echo 'usage: build.sh <ios|android> <output-directory>'; exit 2; }
mkdir -p "$out/assets"
EXPO_NO_TELEMETRY=1 EXPO_NO_DOTENV=1 EXPO_OVERRIDE_METRO_CONFIG="$PWD/.qa/menu-focus/metro.config.js" \
  node_modules/.bin/expo export:embed --platform "$platform" --dev false --minify false \
  --entry-file .qa/menu-focus/index.tsx --bundle-output "$out/menu.js" --assets-dest "$out/assets" --max-workers 4
# A missing stub would mean the real services were bundled.
grep -q 'setTimeout(r, 12000)' "$out/menu.js" || { echo 'STUBS MISSING: do not use this bundle'; exit 1; }
if grep -qE "/api/users/.*/(block|mute|restrict)|/api/reports['\`]" "$out/menu.js"; then echo 'LIVE WRITE ROUTE FOUND: do not use this bundle'; exit 1; fi
echo "ok: $out/menu.js"
