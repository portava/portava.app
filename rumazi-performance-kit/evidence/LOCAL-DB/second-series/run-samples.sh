#!/bin/bash
# One LOCAL-DB run of the W146 harness with raw samples kept.
#   $1 label   $2 worktree api-server dir   $3 output dir   $4 round
# Runs a temporary copy of the committed harness with two added lines: one opts
# the client into the flag-row cache, as the production service client is
# (lib/supabase.ts markHotPathCacheableClient); one prints the raw samples; one
# counts the rank_events rows a single page lands (exact count, before and after).
# The copy is deleted afterwards. Nothing else differs from the committed file.
set -uo pipefail
label=$1; dir=$2; out=$3; i=$4
S=/private/tmp/claude-501/s/042893019946/scratchpad
cd "$dir" || exit 2
export SUPABASE_URL=http://127.0.0.1:${PROXY_PORT:-4000} SUPABASE_SERVICE_ROLE_KEY=$(cat $S/stack/service_role.jwt) W146_LOCAL_DB_URL=http://127.0.0.1:${PROXY_PORT:-4000} WALL_BENCH_DIAG=1
file=src/test/_scratchW146Samples.test.ts
python3 - "$file" <<'PY'
import sys, pathlib
s = pathlib.Path('src/test/wallFirstPageLiveDb.test.ts').read_text()
a = "      _setTestClient(pub, true);\n"
assert s.count(a) == 1
s = s.replace(a, a + "      (await import(\"../lib/hotPathCache.js\"))._markHotPathCacheableForTest(pub); // measurement variant only\n")
b = "      console.log(formatBenchmark(result));\n"
assert s.count(b) == 1
s = s.replace(b, b + "      console.log(\"[samples] \" + JSON.stringify(result.samples.map((x) => Math.round(x * 100) / 100))); // measurement variant only\n")
c = "      await get(\"/api/wall?mode=for_you\");\n      await new Promise((r) => setTimeout(r, 750)); // the response does not await them\n"
assert s.count(c) == 1
count = "(await pub.from(\"rank_events\").select(\"id\", { count: \"exact\", head: true }).eq(\"user_id\", VIEWER_ID)).count"
s = s.replace(c, "      await new Promise((r) => setTimeout(r, 1500)); // measurement variant only: let earlier pages' writes land\n      const __c0 = " + count + ";\n" + c + "      const __c1 = " + count + ";\n      console.log(\"[rows] rank_events rows landed by one page: \" + ((__c1 ?? NaN) - (__c0 ?? NaN))); // measurement variant only\n")
pathlib.Path(sys.argv[1]).write_text(s)
PY
f="$out/w146.samples.$label.round$i.txt"
{ echo "# $label  condition=warmflags  commit=$(git rev-parse --short HEAD)  round=$i  $(date -u +%FT%TZ)  load: $(uptime | sed 's/.*load averages: //')"; node --import tsx/esm --test "$file" 2>&1 | grep -a -v '^{"level"' | grep -a '^\[bench\]\|^\[samples\]\|^\[rows\]\|^\[diag\]\|^\[W146\]\|^ℹ \(tests\|pass\|fail\|cancelled\|skipped\)\|✖'; } > "$f"
rm -f "$file"
grep -a -o 'p50=[0-9.]*ms p95=[0-9.]*ms reads=[0-9]*' "$f" | head -1 | sed "s/^/$label round$i: /"
