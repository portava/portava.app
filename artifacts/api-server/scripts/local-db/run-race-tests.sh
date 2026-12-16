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
OUT_OWNERS="${LOCAL_DB_WORK:-/tmp/portava-local-db-work}/race-owners.tap"
set +e
SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy node --import tsx/esm --test --test-concurrency=1 --test-reporter=tap $FILES | tee "$OUT"
rc=${PIPESTATUS[0]}
# The mounted Trail path on real PostgreSQL: its separate-store recovery (Roam
# waits for the independent RAB owner's receipt), the whole-party reservation and
# the concurrent payer decisions only run here. Each service needs both a mixed
# replacement and a separate paid companion with confirmed carrier legs.
SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy node --import tsx/esm --test --test-reporter=tap \
  --test-name-pattern='shadow database($| · (flight|stay|activity|transport|other) service recovery( with companion)?$)' src/test/eventFailedReads.test.ts | tee "$OUT_OWNERS"
rc_owners=${PIPESTATUS[0]}
set -e
n() { grep -hE "^# $1 " "$OUT" "$OUT_OWNERS" | awk '{s += $3} END {print s}'; }
pass=$(n pass); skip=$(n skipped); fail=$(n fail)
echo "race-db tests: pass=${pass:-?} fail=${fail:-?} skipped=${skip:-?} (exit $rc, owners $rc_owners)"
[ "$rc" = "0" ] || exit "$rc"
[ "$rc_owners" = "0" ] || exit "$rc_owners"
for needle in "Title history retained the original approvals and replay only with complete evidence" \
  "Title edit retained paid seats, decisions, ledger, calendars and both departures" \
  "Independent Buddy acceptance survived" "Native PostgreSQL: two concurrent payer decisions" \
  "Missing Roam publication withheld funded departure for each stop" "Carrier evidence and Roam admission recovered" "Independent service publications retained" \
  "Unrelated private flight survived replacement" "Revocation before acknowledgment retained" "Paid replacement preserved its earlier quote" "Two paid services and four carrier legs" "Two independent service cancellations" "Roam waited for the independent transport receipt"; do
  grep -qF "$needle" "$OUT_OWNERS" || { echo "::error::race-db: the PostgreSQL-only section did not run: $needle" >&2; exit 1; }
done
for kind in flight stay activity transport other; do
  for proof in "Departure and prior approvals stayed closed after traveler or payer rejoined: $kind" "Roam waited for the independent $kind receipt" "Two paid services and four carrier legs required current receipts and posted captures for departure: $kind"; do
    grep -qF "$proof" "$OUT_OWNERS" || { echo "::error::race-db: missing $proof" >&2; exit 1; }
  done
done
[ "${skip:-x}" = "0" ] || { echo "::error::race-db: ${skip:-?} race test(s) skipped — the server was not reached, so nothing was proved" >&2; exit 1; }
[ "${pass:-0}" -gt 0 ] || { echo "::error::race-db: no race test passed" >&2; exit 1; }
