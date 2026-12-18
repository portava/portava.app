#!/usr/bin/env bash
# One replay command for the combined Trips / Core / Roam recovery qualification:
#   bash work/harness/run.sh
# Runs only against the lab cluster (127.0.0.1:57461, data dir <lab>/pg/data).
#   0. verify the frozen archive, the four manifest hashes and the cluster identity
#   1. minimal failing cases B1/B2 on fresh clones of each template
#   2. BEFORE  frozen chain, unmodified: every scenario (mixed + independent)
#   3. AFTER-1 proposed repair 01 only: the happy path (shows the next boundary)
#   4. AFTER   proposed repairs 01+02 (lab-only template): the mixed matrix
#   5. negative controls: mutated observations, and a template with the dispatch fence removed
#   6. SHA256SUMS over the evidence
# Exit status: 0 only if every primary check passes. On the frozen revision the
# combined matrix is blocked, so the expected exit is 1. 3 = a negative control
# was NOT rejected (the checker would be untrustworthy). 4 = setup problem.
set -uo pipefail
LAB=$(cd "$(dirname "$0")/../.." && pwd)
H=$LAB/work/harness
export PATH=/opt/homebrew/opt/postgresql@17/bin:$PATH LC_ALL=en_US.UTF-8 PGHOST=127.0.0.1 PGPORT=57461 PGUSER=postgres
EV=$LAB/evidence/$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$EV"
exec > >(tee "$EV/run.out") 2>&1
echo "lab $LAB"; echo "evidence $EV"

# 0. frozen inputs and manifests
echo "8bf1bec5160ac58aae8dcf0e9aceea0c2365e5e479f76bd0e602f04a7fe80225  $LAB/work/frozen-6fe9fdd.tar" | shasum -a 256 -c - || exit 4
node "$H/manifest.mjs" > "$EV/manifest-v1.json"
node "$H/manifest-amendment-1.mjs" "$EV/manifest-v1.json" > "$EV/manifest-v1.1.json" || exit 4
node "$H/manifest-independent.mjs" > "$EV/manifest-ind-1.json"
node "$H/manifest-independent-amendment-1.mjs" "$EV/manifest-ind-1.json" > "$EV/manifest-ind-1.1.json" || exit 4
for pair in "manifest-v1.json:manifest.sha256" "manifest-v1.1.json:manifest-v1.1.sha256" "manifest-ind-1.json:manifest-independent.sha256" "manifest-ind-1.1.json:manifest-independent-v1.1.sha256"; do
  f=${pair%%:*}; rec=${pair##*:}
  want=$(head -1 "$H/$rec" | cut -d' ' -f1); got=$(shasum -a 256 "$EV/$f" | cut -d' ' -f1)
  [ "$want" = "$got" ] || { echo "$f hash $got differs from recorded $want"; exit 4; }
  echo "$f $got ($(tail -1 "$H/$rec"))"
done
pg_ctl status -D "$LAB/pg/data" >/dev/null || pg_ctl start -D "$LAB/pg/data" -w -l "$LAB/pg/pg.log" \
  -o "-p 57461 -k $LAB/pg -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_connections=200" || exit 4
[ "$(psql -XAtd postgres -c "select current_setting('data_directory')||':'||current_setting('port')")" = "$LAB/pg/data:57461" ] || { echo "unexpected cluster"; exit 4; }
if [ "$(psql -XAtd postgres -c "select count(*) from pg_database where datname='lab_chain_6fe9fdd'")" != 1 ]; then
  echo "rebuilding the migrated template from the frozen tree (several minutes)"
  ( cd "$LAB/src/artifacts/api-server" && LOCAL_DB_URL=postgresql://postgres@127.0.0.1:57461/lab_chain_6fe9fdd LOCAL_DB_WORK=$LAB/work/chain \
      bash scripts/local-db/up.sh ) > "$EV/chain-up.log" 2>&1 || exit 4
fi
for t in tcr_tpl_r1 tcr_tpl_r12 tcr_tpl_fault; do dropdb --if-exists "$t" >/dev/null 2>&1; createdb -T lab_chain_6fe9fdd "$t" || exit 4; done
R=$LAB/work/proposed-repair
psql -XqAd tcr_tpl_r1 -v ON_ERROR_STOP=1 -f "$R/01_trail_mixed_native_payment_status.sql" || exit 4
psql -XqAd tcr_tpl_r12 -v ON_ERROR_STOP=1 -f "$R/01_trail_mixed_native_payment_status.sql" -f "$R/02_trail_service_evidence_payment_status.sql" || exit 4
psql -XqAd tcr_tpl_fault -v ON_ERROR_STOP=1 -f "$R/01_trail_mixed_native_payment_status.sql" -f "$R/02_trail_service_evidence_payment_status.sql" \
  -f "$LAB/work/negative-control/remove_dispatch_fence.sql" || exit 4
{
  echo "node $(node --version)"; echo "pnpm $(cd "$LAB/src" && pnpm --version 2>/dev/null | tail -1)"; psql --version
  echo "$("$LAB/bin/postgrest" --version | head -1) sha256 $(shasum -a 256 "$LAB/bin/postgrest" | cut -d' ' -f1)"
  (cd "$LAB/src/artifacts/api-server" && node -e 'for (const p of ["tsx","@supabase/supabase-js","express","zod"]) console.log(p, require(p + "/package.json").version)')
  psql -XAtd postgres -c "select 'postgis '||default_version from pg_available_extensions where name='postgis'"
  for t in lab_chain_6fe9fdd tcr_tpl_r1 tcr_tpl_r12 tcr_tpl_fault; do
    echo "$t $(psql -XAtd $t -c "select string_agg(proname||'='||encode(sha256(convert_to(prosrc,'UTF8')),'hex'),' ' order by proname) from pg_proc where proname in ('trail_mixed_native','trail_service_evidence','trail_dispatch_current')")"
  done
} > "$EV/versions.txt"; cat "$EV/versions.txt"

# 1. minimal failing cases
mkdir -p "$EV/minimal"
for t in lab_chain_6fe9fdd tcr_tpl_r1 tcr_tpl_r12; do
  d=tcr_min_$t; dropdb --if-exists "$d" >/dev/null 2>&1; createdb -T "$t" "$d"
  for f in b1_trail_mixed_native b2_trail_service_evidence; do psql -Xd "$d" -f "$LAB/work/minimal/$f.sql" > "$EV/minimal/$f.$t.out" 2>&1; done
  dropdb "$d"
done
grep -H "ERROR" "$EV"/minimal/*.out || true

status=0
chk() {
  local m=$1 d=$2 tag=$3 rc; shift 3; echo "== check $tag ($m)"
  node "$H/check.mjs" "$EV/$m" "$d" --report "$d/report-$tag.json" "$@"; rc=$?
  node "$H/barriers.mjs" "$EV/$m" "$d/report-$tag.json" "$d/barriers-$tag" >/dev/null || echo "barrier table not written for $tag"
  return $rc
}
MIXED=H1,K1a,K1b,K2,K3a,K3b,R1a,R1b,R1c,R2a,R2b,R2c,R3a,R3b,R3c,R4a,R4b,R5a,R5b,P4,P6,P5
# 2. BEFORE: frozen chain
HARNESS_TEMPLATE=lab_chain_6fe9fdd node "$H/harness.mjs" "$EV/before"
chk manifest-v1.json "$EV/before" v1 --only $MIXED || status=1
chk manifest-v1.1.json "$EV/before" v1.1 --only $MIXED || status=1
chk manifest-ind-1.json "$EV/before" ind-1 || true
chk manifest-ind-1.1.json "$EV/before" ind-1.1 || status=1
# 3. AFTER-1: repair 01 only
HARNESS_TEMPLATE=tcr_tpl_r1 node "$H/harness.mjs" "$EV/after-repair-01" H1
chk manifest-v1.1.json "$EV/after-repair-01" v1.1 --only H1 || true
# 4. AFTER: repairs 01+02
HARNESS_TEMPLATE=tcr_tpl_r12 node "$H/harness.mjs" "$EV/after" ${MIXED//,/ }
chk manifest-v1.json "$EV/after" v1 --only $MIXED || true
chk manifest-v1.1.json "$EV/after" v1.1 --only ${MIXED%,P5} || status=1
# 5. negative controls
node "$H/negative.mjs" "$EV/manifest-v1.1.json" "$EV/after" H1 "$EV/negative/observation-mutations" || { echo "NEGATIVE CONTROL NOT REJECTED"; status=3; }
HARNESS_TEMPLATE=tcr_tpl_fault node "$H/harness.mjs" "$EV/negative/fence-removed" R1a
if chk manifest-v1.1.json "$EV/negative/fence-removed" fence-removed --only R1a; then echo "NEGATIVE CONTROL NOT REJECTED: fence removal passed"; status=3;
else echo "negative control rejected as expected: fence removal fails R1a"; fi
# 6. digests and cleanup of lab-only templates
for t in tcr_tpl_r1 tcr_tpl_r12 tcr_tpl_fault; do dropdb --if-exists "$t" >/dev/null 2>&1 || true; done
grep -h "ERROR" "$LAB/pg/pg.log" | sed -E 's/^[0-9-]+ [0-9:.]+ [A-Z]+ \[[0-9]+\] //' | sort | uniq -c | sort -rn > "$EV/pg-errors-summary.txt" || true
# run.out is the live transcript (tee keeps writing after this line), so it is not digested.
(cd "$EV" && find . -type f ! -name SHA256SUMS ! -name run.out | sort | xargs shasum -a 256 > SHA256SUMS)
echo "exit $status (0 all primary checks passed; 1 failures or blocked/unexercised scenarios; 3 negative control not rejected; 4 setup)"
exit $status
