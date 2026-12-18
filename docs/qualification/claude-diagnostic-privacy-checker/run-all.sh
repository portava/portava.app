#!/bin/sh
# Reproduces everything offline. Needs only node, patch and shasum.
# Writes build/patched (frozen source + patches/) and logs/. Exit 0 = every expectation held.
cd "$(dirname "$0")" || exit 2
LAB=..; LOG=logs/run.txt; : > "$LOG"; bad=0
say() { echo "$*" | tee -a "$LOG"; }
step() { want=$1; name=$2; shift 2; say ""; say "\$ $*"; "$@" > logs/last.txt 2>&1; got=$?
  grep -E '^# (tests|pass|fail)|^(normal|response|exception) |^Frozen baseline reproduced|^recorded|Hunk|FAILED' logs/last.txt | tee -a "$LOG"
  if [ "$got" = "$want" ]; then say "exit $got (expected) - $name"; else say "exit $got, EXPECTED $want - $name"; tail -40 logs/last.txt | tee -a "$LOG"; bad=1; fi; }
say "node $(node --version), typescript $(node -p "require('$LAB/baseline/typescript.js').version"), $(uname -sm), shasum $(shasum --version)"

baseline() { (cd "$LAB" && shasum -a 256 -c SHA256SUMS > work/logs/sums.txt; s=$?; echo "recorded files OK: $(grep -c ': OK$' work/logs/sums.txt), not OK: $(grep -vc ': OK$' work/logs/sums.txt)"; rm work/logs/sums.txt; [ $s = 0 ] && node baseline/probe.cjs); }
step 0 "frozen inputs unchanged, starter control reproduced (before)" baseline

rm -rf build/patched; mkdir -p build
cp -Rc "$LAB/snapshot" build/patched 2>/dev/null || cp -R "$LAB/snapshot" build/patched
chmod -R u+w build/patched
for p in patches/*.patch; do step 0 "applies cleanly: $p" patch -d build/patched -p1 --fuzz=0 --forward -i "../../$p"; done

T="node --test --test-reporter=tap"
step 0 "each defect is present in the frozen source" $T tests/reproduce.test.cjs
step 1 "the acceptance tests fail on the frozen source" env APP_ROOT="$LAB/snapshot" $T tests/regression.test.cjs
step 0 "the acceptance tests pass on the patched copy" $T tests/regression.test.cjs
step 0 "existing protections, frozen source" $T tests/existing-protections.test.cjs
step 0 "existing protections, patched copy" env APP_ROOT=build/patched $T tests/existing-protections.test.cjs
APPTEST=travel-buddy-standalone/src/services/__tests__/serviceFailure.noMachineStrings.test.ts
step 0 "the app's own service failure test, frozen source" $T "$LAB/snapshot/$APPTEST"
step 0 "the app's own service failure test, patched copy" $T "build/patched/$APPTEST"
step 0 "checker tests, including corrupted copies" $T tests/checker.test.cjs
step 0 "inventory of the frozen source, fully reviewed" node checker/diagnostic-inventory.cjs --root "$LAB/snapshot" --dispositions checker/dispositions.json --check --quiet --out inventory
step 0 "findings.json matches the source, patches and inventory" $T tests/findings.test.cjs
step 0 "synthetic log lines before and after" node tests/write-synthetic-logs.cjs
step 0 "frozen inputs unchanged, starter control reproduced (after)" baseline
rm -f logs/last.txt
say ""; [ $bad = 0 ] && say "ALL EXPECTATIONS HELD" || say "SOMETHING DID NOT MATCH"
exit $bad
