#!/usr/bin/env bash
# bundle.sh <commit> <label> — puts that commit's app source into the ONE lab tree (same paths, same
# node_modules) and makes the Release bundle with the flags of Xcode's own bundling phase.
# Deletes nothing: the previous source moves to swapped/, and an existing bundle is never overwritten.
set -euo pipefail
L=${LAB:?set LAB to a work folder}; H=$(cd "$(dirname "$0")" && pwd); HOST=${LAB_HOST:-127.0.0.1}; PLATFORM=${LAB_PLATFORM:-ios}; A=$L/src/travel-buddy-standalone; REPO=$(git -C "$H" rev-parse --show-toplevel)
c=$(git -C $REPO rev-parse "$1"); O=$L/bundles/$2; [ ! -e $O ] || { echo "$O exists"; exit 1; }
B=$L/swapped/$(date +%H%M%S)-before-$2; mkdir -p $O/assets $L/tmp $B/lib
for d in app src components constants hooks assets modules; do [ ! -e $A/$d ] || mv $A/$d $B/$d; done
[ ! -e $L/src/lib/database.types.ts ] || mv $L/src/lib/database.types.ts $B/lib/
git -C $REPO archive $c travel-buddy-standalone/{app,src,components,constants,hooks,assets,modules} lib/database.types.ts | tar -x -C $L/src
cp $H/lab-entry.js $H/lab-probe.js $A/
cd $A
env -u EXPO_PUBLIC_DEPLOYMENT_ENV TMPDIR=$L/tmp EXPO_PUBLIC_LAB_HOST=$HOST EXPO_PUBLIC_SUPABASE_URL=http://$HOST:47321 EXPO_PUBLIC_SUPABASE_ANON_KEY=fixture-anon-key \
 EXPO_PUBLIC_API_BASE_URL=https://fixture.invalid EXPO_PUBLIC_WEB_ORIGIN=https://fixture.invalid EXPO_PUBLIC_SENTRY_DSN=none PORTAVA_PERSONAL_TEAM=1 \
 NODE_ENV=production CI=1 EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1 \
 npx expo export:embed --entry-file $A/lab-entry.js --platform $PLATFORM --dev false --reset-cache --bundle-output $O/main.js --assets-dest $O/assets --minify false
$A/ios/Pods/hermes-engine/destroot/bin/hermesc -emit-binary -max-diagnostic-width=80 -O -out $O/main.jsbundle $O/main.js 2>/dev/null
echo $c > $O/COMMIT; shasum -a 256 $O/main.jsbundle | tee $O/SHA256; grep -c 'compiler-runtime' $O/main.js; ls -la $O
