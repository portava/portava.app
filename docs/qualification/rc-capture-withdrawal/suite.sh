#!/usr/bin/env bash
# suite.sh <before|refund-race|after|mixed|schedules> <api-server directory> <template database url> <evidence dir>
# Runs the withdrawal and interruption suites and says whether the result is the one
# that arm must give. Each case works in its own copy of the template.
set -euo pipefail
ARM=${1:?arm}; API=${2:?api-server}; URL=${3:?template}; OUT=${4:?evidence directory}
case "$URL" in postgresql://postgres@127.0.0.1:*) ;; *) echo "suite: only a local throwaway server" >&2; exit 2 ;; esac
mkdir -p "$OUT"; TAP=$OUT/$ARM.tap
FENCE=src/test/db/trailWithdrawalFence.db.test.ts; STOPS=src/test/db/trailPaidInterruptions.db.test.ts; CANCEL=src/test/db/trailPaymentCancellation.db.test.ts
export LOCAL_DB_URL=$URL PAID_CHANGE_EVIDENCE=$OUT/$ARM SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy
run() {
  # Keep the complete TAP artifact and stream case names even if a later
  # case stalls and the runner times out before the artifact upload.
  set +e
  (cd "$API" && node --import tsx/esm --test --test-concurrency=2 --test-timeout=900000 --test-reporter=tap "$@") 2>&1 |
    tee "$TAP" | awk '
      /^ *(# Subtest: |(not )?ok [0-9]+ - )/ {
        detail = ($0 ~ /^ *not ok /) ? 40 : 0
        print; fflush(); next
      }
      detail > 0 {
        print substr($0, 1, 400); fflush(); detail--
        if ($0 ~ /^ *[.][.][.] *$/) detail = 0
      }
    '
  rc=$? # pipefail preserves a failing runner or an incomplete evidence file
  set -e
}
count() { awk -v k="# $1" 'index($0, k " ") == 1 { print $3 }' "$TAP"; }
fail() { echo "::error::$ARM: $1"; grep -E '^ *(not ok|# (pass|fail|skipped|todo))|^ +[+-] |error:' "$TAP" | head -60; exit 1; }

case "$ARM" in
  before)
    # I7 and F8 as that revision states them. There they were expected to fail, and they must.
    run --test-name-pattern='I7|F8' "$STOPS" "$FENCE"
    grep -qE '^ *ok .* - I7 a withdrawal before the capture is claimed stops it' "$TAP" || fail "a withdrawal before the claim no longer works"
    for wrong in 'I7 a withdrawal is never confirmed for a payment that is then captured' 'F8 the review does not confirm a payment withdrawal while that payment is being taken'; do
      grep -qE "^ *not ok .* - $wrong" "$TAP" || fail "the race did not happen: $wrong"
    done
    grep -qE '\+ +withdrawn: true' "$TAP" && grep -qE "\+ +decision: 'withdraw_payment'" "$TAP" || fail "the failures are not the confirmed withdrawals"
    ! grep -qE '^ *[+-] +captured' "$TAP" || fail "the capture did not land" # it is 1200 on both sides, so the diff does not show it
    echo "before: both withdrawals were confirmed and USD 12.00 was captured after them" ;;
  refund-race|after|mixed|schedules)
    case "$ARM" in
      refund-race) run --test-name-pattern='K58 ' "$CANCEL" ;;
      after) run "$FENCE" "$STOPS" "$CANCEL" ;;
      mixed) : "${PAID_CHANGE_OLDER_WORKER:?worker of the earlier revision}"; [ -f "$PAID_CHANGE_OLDER_WORKER" ] || fail "no such worker"; run --test-name-pattern='I5|F19|F2[12]|S1' "$FENCE" "$STOPS" ;;
      schedules) run --test-name-pattern='S1|K17' "$FENCE" "$CANCEL" ;;
    esac
    [ "$rc" = 0 ] || fail "exit $rc"
    [ "$(count fail)" = 0 ] && [ "$(count skipped)" = 0 ] && [ "$(count todo)" = 0 ] && [ "$(count pass)" -gt 0 ] || fail "something did not run or did not pass"
    ! grep -qE '^ *(not )?ok .* # (SKIP|TODO)' "$TAP" || fail "a case was skipped"
    if [ "$ARM" = refund-race ]; then
      grep -qE '^ *ok [0-9]+ - K58 ' "$TAP" || fail "K58 did not run"
    fi
    if [ "$ARM" = after ]; then
      for need in I7 F8 F15 F16 F19 F21 F24 F25 F26 F27 F28 F29 F30 F31 F32 F33 N1 N2 S1 S2 K1 K2 K3 K4 K5 K6 K7 K8 K9 K10 K11 K12 K13 K14 K15 K16 K17 K18 K19 K20 K21 K22 K23 K24 K25 K26 K27 K28 K29 K30 K31 K32 K33 K34 K35 K36 K37 K38 K39 K40 K41 K42 K43 K44 K46 K47 K47b K48 K49 K50 K51 K52 K52b K52c K52d K52e K53 K53b K53c K53d K53e K54 K55 K56 K57 K57b K58 K58b K58c K59; do grep -qE "^ *ok .* - $need " "$TAP" || fail "$need did not run"; done
    fi
    echo "$ARM: $(count pass) passed, 0 failed, 0 skipped" ;;
  *) echo "suite: unknown arm $ARM" >&2; exit 2 ;;
esac
