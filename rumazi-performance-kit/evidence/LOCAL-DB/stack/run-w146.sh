#!/bin/bash
# One LOCAL-DB run of the W146 harness in a worktree.
#   $1 label   $2 worktree api-server dir   $3 condition: asis | warmflags   $4 output dir   $5 run index
# "warmflags" runs a temporary copy of the committed harness with ONE added line
# that opts its client into the flag-row cache, as the production service client
# is (lib/supabase.ts markHotPathCacheableClient). The copy is deleted afterwards.
set -uo pipefail
label=$1; dir=$2; cond=$3; out=$4; i=$5
S=/private/tmp/claude-501/s/042893019946/scratchpad
cd "$dir" || exit 2
export SUPABASE_URL=http://127.0.0.1:4000 SUPABASE_SERVICE_ROLE_KEY=$(cat $S/stack/service_role.jwt) W146_LOCAL_DB_URL=http://127.0.0.1:4000 WALL_BENCH_DIAG=1
file=src/test/wallFirstPageLiveDb.test.ts
if [ "$cond" = warmflags ]; then
  file=src/test/_scratchW146Warm.test.ts
  python3 - "$file" <<'PY'
import sys, pathlib
s = pathlib.Path('src/test/wallFirstPageLiveDb.test.ts').read_text()
a = "      _setTestClient(pub, true);\n"
assert s.count(a) == 1
s = s.replace(a, a + "      (await import(\"../lib/hotPathCache.js\"))._markHotPathCacheableForTest(pub); // measurement variant only: flag rows cached as on the production service client\n")
pathlib.Path(sys.argv[1]).write_text(s)
PY
fi
f="$out/w146.$cond.$label.run$i.txt"
{ echo "# $label  condition=$cond  commit=$(git rev-parse --short HEAD)  $(date -u +%FT%TZ)  load: $(uptime | sed 's/.*load averages: //')"; node --import tsx/esm --test "$file" 2>&1 | grep -a -v '^{"level"' | grep -a '^\[bench\]\|^\[diag\]\|^\[W146\]\|^ℹ \(tests\|pass\|fail\|cancelled\|skipped\)\|✖'; } > "$f"
[ "$cond" = warmflags ] && rm -f src/test/_scratchW146Warm.test.ts
grep -a -o 'p50=[0-9.]*ms p95=[0-9.]*ms reads=[0-9]*' "$f" | head -1 | sed "s/^/$label $cond run$i: /"
