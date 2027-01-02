#!/usr/bin/env bash
# run-tests.sh — run the database-backed suites against the harness and REFUSE a
# vacuous pass: every test must run (skipped == 0) and at least one must pass.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
API=$(cd "$HERE/../.." && pwd)
[ -f "$HERE/.env.local-db" ] || { echo "::error::local-db: no .env.local-db — run scripts/local-db/up.sh first" >&2; exit 2; }
# shellcheck disable=SC1091
set -a; . "$HERE/.env.local-db"; set +a
cd "$API"
# FIRST, ALONE, ON THE FRESHLY REPLAYED CHAIN: the certify:migrations amendment
# suite. Its claims are about the CHAIN END — a declared statement fails there, the
# amended block passes — so it must see the database up.sh just built, not one an
# earlier suite left behind: discoveryTrendPostConvergenceStored's S5 once committed
# 3497's rollback and re-apply, which silently redefined "chain end" for every suite
# after it (PR #714 CI). `node --test` SORTS its file arguments (measured on node 24:
# z.test given before a.test still runs a first), so argument order cannot express
# "first"; a separate run before the rest can. A missing file is a failure, so a
# rename cannot quietly drop it back into the sorted pack.
FIRST="src/test/db/postconditionAmendments.db.test.ts"
[ -f "$FIRST" ] || { echo "::error::local-db: $FIRST is missing; it must run first, alone (run-tests.sh)" >&2; exit 2; }
FILES=$(ls src/test/db/*.db.test.ts | grep -vxF "$FIRST" | tr '\n' ' ')
# These contracts run only on a migrated database. Refuse a green run if
# discovery loses a suite, even when all other files in the directory pass.
REQUIRED_DB_SUITES="src/test/db/rabAppointmentBridge.db.test.ts src/test/db/discoveryVisibleServe.db.test.ts src/test/db/tripContinuity.db.test.ts src/test/db/tripContinuity.http.db.test.ts src/test/db/tripInviteResponse.db.test.ts src/test/db/tripReusableOuting.db.test.ts src/test/db/layoverStoredCohortRoundTrip.db.test.ts src/test/db/rabReviewReleaseEffects.db.test.ts src/test/db/stampNonRepeatableOnce.db.test.ts src/test/db/rabPassportServiceReviewsParity.db.test.ts src/test/db/buddyReviewedRefund.db.test.ts src/test/db/moneyPathBoundaries.db.test.ts src/test/db/paidDayRecovery.db.test.ts src/test/db/paidDayNative.db.test.ts src/test/db/trailDrainRehearsal.db.test.ts src/test/db/paidDayViews.db.test.ts src/test/db/rabRefundPayoutClaims.db.test.ts src/test/db/trailCompetingFunds.db.test.ts src/test/db/trailFareRollbackReceipt.db.test.ts src/test/db/trailFreshFundingEvidence.db.test.ts src/test/db/trailPaidChangeTerms.db.test.ts src/test/db/trailPaidInterruptions.db.test.ts src/test/db/trailPaidReconciliation.db.test.ts src/test/db/trailPaidReplacement.db.test.ts src/test/db/trailPartyFundingMix.db.test.ts src/test/db/trailWithdrawalFence.db.test.ts src/test/db/trailMixedNative.db.test.ts src/test/db/trailMixedNativeConfirmedGeneration.db.test.ts src/test/db/trailRetiredReplacement.db.test.ts src/test/db/accountDeletionGeneratedMedia.db.test.ts src/test/db/accountDeletionInterruption.db.test.ts src/test/db/accountDeletionLeftoverFiles.db.test.ts src/test/db/accountDeletionTargetCheck.db.test.ts src/test/db/accountDeletionWriteBlock.db.test.ts src/test/db/bookingOwnerBuddy.db.test.ts src/test/db/bookingOwnerLegacyGrants.db.test.ts src/test/db/bookingOwnerRelease.db.test.ts src/test/db/bookingOwnerRoam.db.test.ts src/test/db/roamRefusedReview.db.test.ts src/test/db/roamWithdrawalHold.db.test.ts src/test/db/roamWithdrawalRollback.db.test.ts src/test/db/notificationCutover.db.test.ts src/test/db/rabLostDisputeReconciliation.db.test.ts src/test/db/rabPayoutReceipts.db.test.ts src/test/db/rentBuddySafetyReportDelivery.db.test.ts src/test/db/rentBuddyCheckout.db.test.ts src/test/db/rentBuddySafetyExitParity.db.test.ts src/test/db/rentBuddySafetyAlertQueue.db.test.ts src/test/db/rentBuddyOffAppCase.db.test.ts src/test/db/rentBuddyBookingChat.db.test.ts src/test/db/rabCancelledBookingStop.db.test.ts src/test/db/rabRefundRequests.db.test.ts src/test/db/trailPaymentCancellation.db.test.ts src/test/db/trailCreditReturn.db.test.ts src/test/db/rabDisputeReconciliation.db.test.ts src/test/db/rabDisputedPayouts.db.test.ts src/test/db/rabFailedRefunds.db.test.ts src/test/db/rabLossFindings.db.test.ts src/test/db/rabLossShare.db.test.ts src/test/db/rabRefundByHand.db.test.ts src/test/db/rabRefundReconciliation.db.test.ts src/test/db/rabReplacementFinance.db.test.ts src/test/db/rabSinglePayoutPath.db.test.ts src/test/db/bookingDecisions.db.test.ts src/test/db/bookingCaptureRehearsal.db.test.ts src/test/db/bookingCaptureOutcomeProposal.db.test.ts src/test/db/bookingMaterialChangePolicy.db.test.ts src/test/db/bookingSupplementaryCapture.db.test.ts src/test/db/bookingPaymentDraftsTogether.db.test.ts src/test/db/bookingFullReturn.db.test.ts src/test/db/rabChangeFinance.db.test.ts src/test/db/rabDuplicateDecisions.db.test.ts src/test/db/rabFinanceRollbackProposals.db.test.ts src/test/db/bookingCoordinatorCycle.db.test.ts src/test/db/bookingRoamExpiryRehearsal.db.test.ts src/test/db/bookingBuddyReleaseRehearsal.db.test.ts src/test/db/eventManagerErasure.db.test.ts src/test/db/eventAdmission.db.test.ts src/test/db/groupCallPresence.db.test.ts src/test/db/telegraphCardOnce.db.test.ts src/test/db/rollbackOrderGuards.db.test.ts src/test/db/postcardShellDraft.db.test.ts src/test/db/releaseContractGaps.db.test.ts src/test/db/compassMemoryCommit.db.test.ts src/test/db/roamRetirementReconciliation.db.test.ts src/test/db/trailDispatchRollback.db.test.ts src/test/db/trailPairedReapproval.db.test.ts src/test/db/trailTwoStopAdmission.db.test.ts src/test/db/tripChatReturnFloor.db.test.ts src/test/db/tripMemberLimit.db.test.ts src/test/db/tripReturnChatRecovery.db.test.ts src/test/db/tripLeave.db.test.ts src/test/db/pushEndedSessions.db.test.ts src/test/db/tripRemovedChatReturn.db.test.ts src/test/db/tripChatEveryRole.db.test.ts src/test/db/tripRecordInvitedAgain.db.test.ts src/test/db/trailDepartureLostDispute.db.test.ts src/test/db/eventCommunityAssignment.db.test.ts src/test/db/roamStopAndHostNotices.db.test.ts src/test/db/roamUnsentNotices.db.test.ts src/test/db/safeReturnShareEndTime.db.test.ts src/test/db/safeReturnShareReplacement.db.test.ts src/test/db/roamApprovalRestart.db.test.ts src/test/db/tripInviteAccess.db.test.ts src/test/db/tripInviteAccess.http.db.test.ts src/test/db/tripLeave.http.db.test.ts src/test/db/visualAcceptance.db.test.ts src/test/db/safeReturnAccess.db.test.ts src/test/db/postcardCaptureUpload.db.test.ts src/test/db/postcardCanonicalLifecycle.db.test.ts src/test/db/accountDeletionRelease.db.test.ts src/test/db/eventMenuSchemaReload.http.db.test.ts src/test/db/roamOldAppRequests.http.db.test.ts src/test/db/rabUnquotedWriteDeadline.db.test.ts src/test/db/eventAdmissionReturn.db.test.ts src/test/db/clientRightsRehearsal.db.test.ts src/test/db/roamRolloutWindow.db.test.ts src/test/db/releasedAppJoinRequests.http.db.test.ts src/test/db/signOutAcrossProcesses.db.test.ts src/test/db/locationPreferencesRow.db.test.ts src/test/db/withdrawnAcrossProcesses.db.test.ts src/test/db/tripDecisionRouteChain.db.test.ts src/test/db/auditSchemaDecisionOne.db.test.ts src/test/db/hostedStructureChecks.db.test.ts src/test/db/trailDraftCancellationRemoval.db.test.ts src/test/db/rabReviewOneReleaseRule.db.test.ts src/test/db/rabOneChangeDecision.db.test.ts src/test/db/friendRequestDecisions.db.test.ts src/test/db/lateAnswersMigrations.db.test.ts src/test/db/lateAnswers.http.db.test.ts src/test/db/rabRepeatedHourSlots.db.test.ts src/test/db/inviteSlotReconcile.db.test.ts src/test/db/tripRemovalLikeLeaving.db.test.ts src/test/db/accountDeletionGroupHost.db.test.ts src/test/db/eventPlacesFinishedLater.db.test.ts src/test/db/overtakenDecisions.db.test.ts src/test/db/tripInvitationWayBack.db.test.ts src/test/db/tripMembershipRaces.db.test.ts src/test/db/buddyBookingDecisions.db.test.ts src/test/db/eventMeetupDecisions.db.test.ts src/test/db/layoverCrewDecisions.db.test.ts src/test/db/layoverDecisions.db.test.ts src/test/db/memoryHighlightStoryDecisions.db.test.ts src/test/db/momentsGemsMediaDecisions.db.test.ts src/test/db/passportProfileDecisions.db.test.ts src/test/db/rentBuddyAdminDecisions.db.test.ts src/test/db/telegraphDecisions.db.test.ts src/test/db/telegraphDecisionsMigration.db.test.ts src/test/db/tripPlaceDecisions.db.test.ts src/test/db/leavesNothingBehind.db.test.ts"
for suite in $REQUIRED_DB_SUITES; do
  case " $FILES " in
    *" $suite "*) ;;
    *) echo "::error::local-db: missing required suite $suite" >&2; exit 2 ;;
  esac
done
# CI runs this file in several jobs at once, each with its OWN database, because
# the whole list no longer fits one job's time limit. Within a job the files stay
# serial (see below). LOCAL_DB_SHARD=k/n picks every n-th file; unset runs them all.
# shard.sh refuses a malformed or out-of-range value, and an empty share.
FILES=$(printf '%s\n' $FILES | bash "$HERE/shard.sh" "${LOCAL_DB_SHARD:-1/1}" | tr '\n' ' ')
[ -n "${FILES// /}" ] || { echo "::error::local-db: no suite selected for shard ${LOCAL_DB_SHARD:-1/1}" >&2; exit 2; }
echo "local-db shard ${LOCAL_DB_SHARD:-1/1}: $(echo $FILES | wc -w | tr -d ' ') suite files"
OUT_FIRST="${LOCAL_DB_WORK:-/tmp/portava-local-db-work}/tests-first.tap"
mkdir -p "$(dirname "$OUT_FIRST")"
# Whole-database snapshot leases reject pre-existing users. Other suites
# intentionally keep users on this disposable database (e.g. booking chat).
# Node sorts arguments, so partition AFTER sharding and invoke it separately.
# A snapshot lease puts the database back from a dump. The rights and rules are
# the same, but PostgreSQL then prints some brackets and grants in another order.
# Suites that compare the catalog as text carry this mark and run before that.
chain=""
pressed=""
ordinary=""
for suite in $FILES; do
  if grep -q 'run-tests.sh: before any suite that rebuilds the database' "$suite"; then
    chain="$chain $suite"
  elif grep -q 'pressedLayoverDb' "$suite"; then
    pressed="$pressed $suite"
  elif [ "$?" = 1 ]; then
    ordinary="$ordinary $suite"
  else
    echo "::error::cannot classify $suite" >&2
    exit 2
  fi
done
set +e
SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy node --import tsx/esm --test --test-concurrency=1 --test-reporter=tap "$FIRST" | tee "$OUT_FIRST"
rc_first=$?
reports=("$OUT_FIRST")
rc=0
for FILES in "$chain" "$pressed" "$ordinary"; do
  [ -n "$FILES" ] || continue
  if [ "$FILES" = "$chain" ]; then
    OUT="${LOCAL_DB_WORK:-/tmp/portava-local-db-work}/tests-chain.tap"
  elif [ "$FILES" = "$pressed" ]; then
    OUT="${LOCAL_DB_WORK:-/tmp/portava-local-db-work}/tests-pressed.tap"
  else
    OUT="${LOCAL_DB_WORK:-/tmp/portava-local-db-work}/tests.tap"
  fi
  reports+=("$OUT")
# --test-concurrency=1 IS LOAD-BEARING, not a slowdown someone can tidy away.
#
# `node --test` runs FILES IN PARALLEL by default, and all 19 of these share ONE
# mutable database. They were written serially — each seeds users, does its work
# and deletes by owner_id in an after() hook — and none of them was written to be
# concurrent-safe with the others.
#
# MEASURED 2026-09-13 on CI job 103677862222 (head b3c561dc3), which had passed on
# the head before it and on every head before that: TWO suites died in their
# CLEANUP hook with `deadlock detected`, and the cycle is exactly what parallel
# files produce here —
#
#   process 675/699: DELETE FROM public.trips WHERE owner_id = ...
#                    -> cascade -> DELETE FROM ONLY trip_outbox WHERE event_id = ...
#   process 674:     SELECT public.trip_map_projection_drain(1000, false)
#                    -> DELETE FROM trip_outbox WHERE event_id = ...
#
# Two transactions taking the same trip_outbox rows in different orders. Postgres
# picked one and aborted it; the suite reported a hook failure, and the job was
# red on something no commit in it had touched.
#
# REPRODUCED 2026-09-13 before this line was changed, because CI's timing does not
# occur on every machine and "it passes now" would have proved nothing. Three full
# parallel runs of all 19 suites on the dev box: 89/89, zero deadlocks. Eight more
# runs of just the four colliding suites at --test-concurrency=4: zero. The window
# is narrow. So the CYCLE was reproduced directly instead, on the real table, with
# two psql sessions taking the same two trip_outbox rows in opposite order:
#
#   concurrent, opposite order -> `deadlock detected`, psql exit 3   (1 of 1)
#   the same deletes serialised -> both exit 0                       (0 of 2)
#
# Postgres's message there is the same shape as CI's, down to `psql exited 3`.
# What is proved: the cycle is real and serialising removes it. What is NOT proved
# and is not claimed: that these 19 files can never collide some other way.
#
# This is NOT fixed by retrying the deadlock. A retry would make the symptom rarer
# and leave 19 suites racing each other over one database, where the next collision
# is a torn read somebody has to diagnose from scratch. Serial files remove the
# class.
#
# THE COST, measured on the same box rather than guessed: parallel 13s, serial 37s
# for 89/89. ~24 seconds, once per CI run, to stop a shared-database test harness
# racing itself. That trade is the reason this comment is longer than the flag.
SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy node --import tsx/esm --test --test-concurrency=1 --test-reporter=tap $FILES | tee "$OUT"
status=$?
  if [ "$status" != 0 ]; then rc=$status; fi
done
set -e
# Require a complete summary and a real pass for every invocation.
tally() {
  awk -v field="$1" '
    FNR == 1 { n=0 }
    $1 == "#" && $2 == field && NF == 3 && $3 ~ /^[0-9]+$/ {
      if (++n != 1 || (field == "pass" && $3 == 0)) exit 1
      total += $3
      count++
    }
    END { if (count != ARGC - 1) exit 1; print total }
  ' "${reports[@]}"
}
pass=$(tally pass); skip=$(tally skipped); fail=$(tally fail)
echo "local-db tests: pass=${pass:-?} fail=${fail:-?} skipped=${skip:-?} (exit first=$rc_first rest=$rc)"
[ "$rc_first" = "0" ] || exit "$rc_first"
[ "$rc" = "0" ] || exit "$rc"
[ "${skip:-1}" = "0" ] || { echo "::error::local-db: ${skip:-?} test(s) skipped — a skipped database test verified nothing" >&2; exit 1; }
[ "${fail:-1}" = 0 ] || exit 1
[ "${pass:-0}" -gt 0 ] || { echo "::error::local-db: no test passed" >&2; exit 1; }

# Node counts skipped tests but a skipped describe() can report zero skips.
# Inspect TAP result lines in every run, including nested suites.
awk '/^[[:space:]]*(not )?ok [0-9]+ .* # SKIP([[:space:]]|$)/ { skipped=1 }
     END { exit skipped ? 1 : 0 }' "${reports[@]}" || {
  echo "::error::local-db: skipped TAP result in database tests" >&2
  exit 1
}
