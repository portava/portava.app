#!/bin/sh
# Reproduce all outstanding local handoff failures, retaining each exit status.
# Usage from Claude's artifacts/api-server: sh /path/to/verify-claude-payments.sh
set -eu
checks=$(CDPATH='' cd "$(dirname "$0")" && pwd -P)
before=$(CDPATH='' cd "$checks/../../artifacts/api-server" && pwd -P)
candidate=$(pwd -P)
test -f src/test/trailFundingSnapshot.test.ts
test -f src/services/payments/bookingPayments/webhookProcessor.ts
if [ "$before" = "$candidate" ]; then
  echo 'Run from the separate Payments checkout to compare the two workers.' >&2
  exit 2
fi
export SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy EVENT_MENU_RANKING_MODE=shadow
unset LOCAL_DB_URL TRIPS_RACE_DATABASE_URL TRIPS_NATIVE_RACE_BIN TRIPS_SERVICE_KIND
node --version
printf 'Integrated base %s\nPayments %s\n' "$(git -C "$before" rev-parse HEAD)" "$(git rev-parse HEAD)"
shasum -a 256 src/services/payments/trailFareAuthority.ts src/services/payments/bookingPayments/webhookProcessor.ts src/migrations/4320_trail_fare_disputes.sql
failures=0
check_payment_case() {
  label=$1
  shift
  result=0
  "$@" || result=$?
  printf '\n%s exit %s\n' "$label" "$result"
  if [ "$result" -ne 0 ]; then failures=$((failures + 1)); fi
}
check_payment_case funding-controls node --import tsx/esm --test src/test/trailFundingSnapshot.test.ts
check_payment_case receipt node --import tsx/esm "$checks/pulse-trips/verify_optional_receipts.mjs"
check_payment_case identity node --import tsx/esm "$checks/pulse-trips/verify_optional_receipts.mjs" --identity
check_payment_case linked node --import tsx/esm "$checks/pulse-trips/verify_optional_receipts.mjs" --linked
check_payment_case buddy-order sh "$checks/verify-booking-dispute-order.sh"
cd "$before"
export PAYMENTS_NEXT_API="$candidate" CHECK_TRAIL_LOSS_JOURNAL=1
check_payment_case trail-upgrade node --import tsx/esm --test "$checks/trail-dispute-upgrade.test.mjs"
printf '\nFailed groups %s of 6\n' "$failures"
test "$failures" -eq 0
