#!/usr/bin/env bash
# One Release native build, three copies: only main.jsbundle, its assets and the bundle ID differ.
set -euo pipefail
L=${LAB:?set LAB}; U=${LAB_DEVICE:?set LAB_DEVICE}
for v in "$@"; do
  D=$L/app/$v; [ ! -e $D ] || { echo "$D exists"; exit 1; }; mkdir -p $D; cp -Rc $L/app/Portava.app $D/Portava.app; a=$D/Portava.app
  cp $L/bundles/$v/main.jsbundle $a/main.jsbundle; cp -R $L/bundles/$v/assets/ $a/
  /usr/libexec/PlistBuddy -c "Set CFBundleIdentifier com.lab.perf.$v" -c "Set CFBundleDisplayName Perf $v" $a/Info.plist
  for x in $a/PlugIns/*.appex; do [ -e "$x" ] || continue; /usr/libexec/PlistBuddy -c "Set CFBundleIdentifier com.lab.perf.$v.$(basename $x .appex)" $x/Info.plist; codesign --force --sign - --preserve-metadata=entitlements $x; done
  codesign --force --sign - --preserve-metadata=entitlements $a; xcrun simctl install $U $a; echo "installed $v"
done
