#!/usr/bin/env bash
# run-race-tests.sh — run the Trail/RAB concurrency proofs against a real PostgreSQL
# server and REFUSE a vacuous pass (skipped == 0, at least one pass).
#
# These tests open several sessions at once against the production functions
# (trail_claim_funded_fare, the RAB reservation lock). PGlite has one session, so
# in the ordinary `test` list they skip; until this script they ran only on a
# developer's machine with TRIPS_NATIVE_RACE_BIN set. Each test creates its own
# throwaway database on the server named by TRIPS_RACE_DATABASE_URL and drops it
# afterwards, so nothing here touches the replayed chain the kernel suites use.
set -euo pipefail
: "${TRIPS_RACE_DATABASE_URL:?set TRIPS_RACE_DATABASE_URL to a PostgreSQL server URL (a superuser; each test creates a database)}"
API=$(cd "$(dirname "$0")/../.." && pwd)
cd "$API"
FILES="src/test/trailPartyFundingRace.test.ts src/test/rabUnsubmittedRace.test.ts src/test/trailFareReleaseRace.test.ts"
for f in $FILES; do [ -f "$f" ] || { echo "::error::race-db: $f is missing" >&2; exit 2; }; done
OUT="${LOCAL_DB_WORK:-/tmp/portava-local-db-work}/race.tap"
mkdir -p "$(dirname "$OUT")"
set +e
SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy node --import tsx/esm --test --test-concurrency=1 --test-reporter=tap $FILES | tee "$OUT"
rc=${PIPESTATUS[0]}
set -e
n() { grep -hE "^# $1 " "$OUT" | awk '{print $3}' | tail -1; }
pass=$(n pass); skip=$(n skipped); fail=$(n fail)
echo "race-db tests: pass=${pass:-?} fail=${fail:-?} skipped=${skip:-?} (exit $rc)"
[ "$rc" = "0" ] || exit "$rc"
[ "${skip:-x}" = "0" ] || { echo "::error::race-db: ${skip:-?} race test(s) skipped — the server was not reached, so nothing was proved" >&2; exit 1; }
[ "${pass:-0}" -gt 0 ] || { echo "::error::race-db: no race test passed" >&2; exit 1; }
