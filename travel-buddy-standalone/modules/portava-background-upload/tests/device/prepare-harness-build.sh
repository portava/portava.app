#!/usr/bin/env bash
# Turn an already-prebuilt THROWAWAY checkout into the device-harness build:
# swap the JS entry and trust a one-run localhost certificate. Native code is
# not changed. Refuses to run outside CI so it can never edit a working tree.
#   prepare-harness-build.sh <output dir for the server key and certificate>
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "CI only" >&2; exit 1; }
out="$(mkdir -p "$1" && cd "$1" && pwd)"
app="$(cd "$(dirname "$0")/../../../.." && pwd)"
main="$app/android/app/src/main"
[ -f "$main/AndroidManifest.xml" ] || { echo "run expo prebuild first" >&2; exit 1; }

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj '/CN=Upload harness CA' \
  -addext 'basicConstraints=critical,CA:TRUE' -keyout "$tmp/ca.key" -out "$tmp/ca.pem" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj '/CN=localhost' -keyout "$out/server.key" -out "$tmp/server.csr" 2>/dev/null
printf 'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\n' > "$tmp/ext"
openssl x509 -req -days 30 -in "$tmp/server.csr" -CA "$tmp/ca.pem" -CAkey "$tmp/ca.key" -CAcreateserial \
  -extfile "$tmp/ext" -out "$out/server.pem" 2>/dev/null

mkdir -p "$main/res/raw" "$main/res/xml"
cp "$tmp/ca.pem" "$main/res/raw/upload_harness_ca.pem"
cat > "$main/res/xml/upload_harness_network.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <domain-config><domain includeSubdomains="false">localhost</domain>
    <trust-anchors><certificates src="@raw/upload_harness_ca" /></trust-anchors>
  </domain-config>
</network-security-config>
XML
node - "$app" <<'JS'
const fs = require('node:fs'); const path = require('node:path'); const app = process.argv[2];
const manifest = path.join(app, 'android/app/src/main/AndroidManifest.xml');
const before = fs.readFileSync(manifest, 'utf8');
if (before.includes('networkSecurityConfig')) throw new Error('the app already declares a networkSecurityConfig');
const after = before.replace('<application ', '<application android:networkSecurityConfig="@xml/upload_harness_network" ');
if (after === before) throw new Error('no <application> tag to edit');
fs.writeFileSync(manifest, after);
const pkgFile = path.join(app, 'package.json'); const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
pkg.main = './modules/portava-background-upload/tests/device/DeviceHarness.tsx';
fs.writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);
JS
echo "harness entry and certificate are in place"
