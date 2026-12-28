#!/usr/bin/env bash
# Compile the existing Expo app, using its own native modules and app entry.
# A successful result certifies compilation/linking/bundling only. No device
# is booted, no production service is contacted, and no EAS build is requested.
set -euo pipefail

platform="${1:-}"
case "$platform" in
  android|ios) ;;
  *) printf 'Usage: bash %s android|ios ABSOLUTE_EVIDENCE_DIR\n' "$0" >&2; exit 2 ;;
esac
evidence="${2:-}"
if [[ "$evidence" != /* || "$evidence" == / ]]; then
  printf 'An absolute, non-root evidence directory is required.\n' >&2
  exit 2
fi

app_root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$app_root"
mkdir -p "$evidence"
evidence="$(cd "$evidence" && pwd)"

# This script is safe to invoke without an EAS profile or a local .env file.
# Reassert the placeholders at the build boundary as well as in the workflow.
export CI=1 EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1 SENTRY_DISABLE_AUTO_UPLOAD=true
export EXPO_PUBLIC_SUPABASE_URL=https://localhost:8443
export EXPO_PUBLIC_SUPABASE_ANON_KEY=ci-placeholder
export EXPO_PUBLIC_API_BASE_URL=https://localhost:8443
export EXPO_PUBLIC_WEB_ORIGIN=https://localhost:8443
export EXPO_PUBLIC_SENTRY_DSN=none
if [[ -n "${ENTRY_FILE:-}" ]]; then
  printf 'ENTRY_FILE overrides are refused: this verifies the real app entry.\n' >&2
  exit 2
fi

node scripts/check-native-package-config.mjs | tee "$evidence/native-packages.json"
node --import tsx/esm --test src/lib/__tests__/browserNativePatch.test.ts | tee "$evidence/webview-patch-tests.log"
node node_modules/expo-modules-autolinking/bin/expo-modules-autolinking.js \
  react-native-config --platform "$platform" --project-root "$app_root" --json > "$evidence/autolinking.json"

node - "$platform" "$evidence" <<'NODE'
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync, realpathSync, writeFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const [platform, out] = process.argv.slice(2);
const pkg = JSON.parse(readFileSync('package.json'));
const config = JSON.parse(readFileSync('app.json')).expo;
assert.equal(pkg.main, 'expo-router/entry', 'The real app entry must remain selected.');
assert.equal(config.name, 'Rumazi');
assert.equal(config.newArchEnabled, true, 'Compile the production new-architecture app.');
const resolved = JSON.parse(readFileSync(join(out, 'autolinking.json'))).dependencies['react-native-webview'];
const native = realpathSync('node_modules/react-native-webview');
assert.equal(realpathSync(resolved?.root), native, 'Autolinking must use this app’s patched WebView.');
assert.ok(resolved.platforms[platform], `WebView is not registered for ${platform}.`);
const webview = JSON.parse(readFileSync(join(native, 'package.json')));
assert.equal(webview.version, '13.15.0');
writeFileSync(join(out, 'scope.json'), JSON.stringify({
  commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  platform, architecture: platform === 'ios' ? 'arm64' : 'x86_64',
  appEntry: pkg.main, appName: config.name,
  appId: platform === 'ios' ? config.ios.bundleIdentifier : config.android.package,
  webViewVersion: webview.version,
  patchSha256: createHash('sha256').update(readFileSync('patches/react-native-webview@13.15.0.patch')).digest('hex'),
  apiOrigin: process.env.EXPO_PUBLIC_API_BASE_URL,
  supabaseOrigin: process.env.EXPO_PUBLIC_SUPABASE_URL,
  verification: 'native compilation, linking and production-entry bundling',
  deviceInteractions: 'not executed',
}, null, 2) + '\n');
NODE

node node_modules/expo/bin/cli prebuild --platform "$platform" --no-install \
  --skip-dependency-update react,react-native 2>&1 | tee "$evidence/prebuild.log"
# Prebuild may generate native projects, but cannot silently change the frozen
# package inputs whose patch the preceding guard checked.
git diff --exit-code -- package.json pnpm-lock.yaml pnpm-workspace.yaml patches/

if [[ "$platform" == android ]]; then
  java -version 2>&1 | tee "$evidence/java-version.txt"
  (
    cd android
    ./gradlew :app:assembleRelease -PreactNativeArchitectures=x86_64 \
      -Dorg.gradle.jvmargs='-Xmx4g -XX:MaxMetaspaceSize=1g' \
      --max-workers=2 --no-build-cache --no-daemon --stacktrace
  ) 2>&1 | tee "$evidence/android-build.log"
  artifact="$evidence/Rumazi-x86_64.apk"
  cp android/app/build/outputs/apk/release/app-release.apk "$artifact"
  unzip -l "$artifact" > "$evidence/apk-contents.txt"
  for required in assets/index.android.bundle lib/x86_64/libexpo-modules-core.so lib/x86_64/libexpo_openmls.so lib/x86_64/libreactnative.so; do
    grep -F "$required" "$evidence/apk-contents.txt"
  done
  dex_dir="$(mktemp -d)"
  unzip -q "$artifact" 'classes*.dex' -d "$dex_dir"
  # Inspect native DEX, not the JS bundle, for the patched synchronous method.
  grep -aFl 'RNCWebViewModule' "$dex_dir"/classes*.dex > "$evidence/webview-native-module.txt"
  grep -aFl 'getBrowserPolicyVersion' "$dex_dir"/classes*.dex > "$evidence/webview-native-policy.txt"
else
  export EXPO_OPENMLS_IOS_PLATFORMS=iphonesimulator
  xcodebuild -version | tee "$evidence/xcode-version.txt"
  xcrun --sdk iphonesimulator --show-sdk-version | tee "$evidence/simulator-sdk.txt"
  pod --version | tee "$evidence/cocoapods-version.txt"
  pod install --project-directory=ios 2>&1 | tee "$evidence/pod-install.log"
  cp ios/Podfile.lock "$evidence/Podfile.lock"
  grep -F 'react-native-webview (13.15.0)' ios/Podfile.lock
  build_dir="$(mktemp -d)"
  xcodebuild -workspace ios/Rumazi.xcworkspace -scheme Rumazi \
    -configuration Release -sdk iphonesimulator \
    -destination 'generic/platform=iOS Simulator' -derivedDataPath "$build_dir" \
    -resultBundlePath "$evidence/compile.xcresult" -jobs 2 \
    ARCHS=arm64 ONLY_ACTIVE_ARCH=YES \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY= \
    build 2>&1 | tee "$evidence/ios-build.log"
  sim_app="$build_dir/Build/Products/Release-iphonesimulator/Rumazi.app"
  test -s "$sim_app/main.jsbundle"
  executable="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$sim_app/Info.plist")"
  xcrun lipo -verify_arch arm64 "$sim_app/$executable"
  grep -aFq 'RNCWebViewModule' "$sim_app/$executable"
  grep -aFq 'getBrowserPolicyVersion' "$sim_app/$executable"
  artifact="$evidence/Rumazi-arm64-simulator.zip"
  ditto -c -k --keepParent "$sim_app" "$artifact"
fi

node - "$evidence" "$artifact" <<'NODE'
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { basename, join } = require('node:path');
const [out, artifact] = process.argv.slice(2);
const scope = JSON.parse(readFileSync(join(out, 'scope.json')));
writeFileSync(join(out, 'result.json'), JSON.stringify({
  ...scope, result: 'compiled', artifact: basename(artifact),
  artifactSha256: createHash('sha256').update(readFileSync(artifact)).digest('hex'),
}, null, 2) + '\n');
console.log(`Compiled ${scope.appName}: ${scope.platform} ${scope.architecture}. Native UI interactions were not executed.`);
NODE
