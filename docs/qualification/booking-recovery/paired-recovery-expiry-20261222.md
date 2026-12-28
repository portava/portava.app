# Paired Buddy and Roam recoveries: the 15-minute expiry

Date: 2026-12-22. Base: `d046142d6` (head of pull request 832).

This note is for Codex. The owner of paired recoveries (`trail_mixed_recoveries`, `trail_mixed_claim`, the Trail worker) is outside the booking-recovery assignment, which covers the standalone Roam coordinator, the standalone Buddy coordinator and the host's release of assisted-offer tickets. Nothing here was changed or tested by that assignment. It records the owner's decision and what the code does today, from reading it.

## The decision

Given by the owner on 2026-12-22:

1. The same 15-minute expiry applies to the unexecuted requests of a paired recovery.
2. Both sides must be valid before either executes.
3. If either side has already executed, or a payment is under way, the recovery goes to reconciliation. It is not expired automatically and not retried automatically.

The owner called the 15 minutes a proposed default, to be checked against real booking flows.

Added by the owner later the same day:

4. The original enqueue time is stored. It is the start of the 15 minutes.
5. No time is inferred for a recovery that was queued before the rule existed and whose history is unknown.
6. A recovery that has partly executed is reconciled before any expiry or release.
7. Fresh approval is needed whenever the payable price, the currency or a material booking term changes, and a revoked coordinator permission is ended for good on both sides, also when it is restored with the same expiry. Both apply to a pair as they do to a standalone request.

## What the code does today

Read from `4283_trail_mixed_recovery.sql`; later migrations that touch the table (4284, 4286, 4296, 4305, 4318, 4332 to 4334, 4346, 4348, 4353, 4354, 4368, 4369, 4391) were not read line by line for this note.

- `trail_mixed_recoveries` has two time columns: `due`, and `original_release_observed_at` for a replacement. There is no creation or enqueue time.
- `trail_mixed_claim` selects a row whose status is not `completed` and whose `due` has passed, and sets `due` to now plus 30 seconds at every claim. A recovery that is never completed is therefore claimed again every 30 seconds for as long as a worker runs, with no upper limit.
- The Roam half of a pair is taken out of the standalone queue: `roam_core_claim` skips every job named in `trail_mixed_recoveries.roam`. A 15-minute rule written only into `roam_core_claim` does not reach it.
- Status values written by the claim: `pending` (neither side done), `partial` (one side done), `completed`, `review_required`, `awaiting_original_release`, `awaiting_reapproval`. There is no expired status.
- "One side done" is already computed by `trail_mixed_native`: `assigned` for the Buddy side (operation `confirmed` with a receipt and a live booking) and `admitted` for the Roam side. `rabReleased` in the same function already reads the payment rows of the booking.

## What is missing

1. A time of first enqueue on the recovery that the claim does not move.
2. The expiry, in the claim so that it holds when no sweeper runs. Suggested rule, to be confirmed by Codex against the worker:
   - `pending` and older than 15 minutes: neither side has executed. Close it as needing fresh approval, release the Buddy reservation and close the Roam job with its grant ended, so that approving again gives new operations on both sides.
   - `partial`, or any payment attempt for the booking that is neither `failed` nor `canceled`, or a Roam request already sent: do not expire. Mark it for reconciliation and leave both sides as they are.
3. The earlier deadline wins: a consent, offer, attestation (`rab_owner_operations.valid_until`) or meeting deadline before the 15 minutes ends the recovery at that time.
4. "Both sides valid before execution" is partly there: the claim compares the reviewed plan (`trail_reviewed_job`, `trail_mixed_matches`) and sets `review_required` on a mismatch. Whether it also checks the Buddy coordinator's contract and the Roam trip permission at claim time I did not establish; the follow-up decision that a permission switched off is withdrawn consent applies to both.
5. A recovery already waiting when the rule is installed has no enqueue time, and the owner decided that none is inferred. For standalone Roam jobs the decision is to close them at installation and end their grant in the same transaction. For a pair that is safe only for `pending` rows after a reconciling read shows that neither side executed; `partial` rows, and rows with a payment under way, go to reconciliation and are neither expired nor released.
6. The booker has to be told that fresh approval is required. I found no notice written by the claim.
7. Price. The Buddy side's review digest covers amount, currency and terms (`rab_owner_review`). The Roam side stores no price. Whether the paired review (`trail_reviewed_job`, `trail_mixed_matches`) ends the Roam approval when the Buddy price of the same stop changes was not read.

## Tests that would show it

None are written. They belong with the paired-recovery suites (`trailRetiredReplacement.db.test.ts` and the fixture in `test/helpers/trailMixedRecoveryFixture.ts`), which another assignment owns. The cases, in the same shape as the standalone tests in `bookingDecisionsPending.db.test.ts`:

1. A `pending` pair aged 14 minutes dispatches both sides; aged 16 minutes it executes neither, both sides are released, and approving again gives new operations and one request.
2. A worker that dies holding the lease does not restart the 15 minutes.
3. A `partial` pair aged 16 minutes is not expired: the executed side keeps its receipt, the other side does not execute, and the status says reconciliation.
4. A pair with a payment attempt under way aged 16 minutes is not expired and not retried.
5. The Buddy contract or the Roam trip permission goes off while the pair waits: neither side executes, and switching it back on revives nothing.
6. Two workers claim the same aged pair at once: one outcome, no request.

## What this note is not

It is a reading of one migration and a list of proposed tests. Nothing was run. It makes no claim about hosted or production behaviour.

## December 22 paired database rehearsal

Codex added a [transaction-only SQL fixture](../../../artifacts/api-server/src/test/db/fixtures/bookingPairedExpiryRehearsal.sql) and ten cases in the [retired replacement suite](../../../artifacts/api-server/src/test/db/trailRetiredReplacement.db.test.ts). The fixture stores the original enqueue time separately from the next claim time, caps leases at fifteen minutes, and stops old jobs of unknown age at installation. It inspects both native operations and payment evidence before releasing unused holds. Since December 28 a pair whose Buddy is confirmed and whose Roam request was recorded is not stopped by its age. It waits for the host until the deadline the outing gave its party. A revoked permission on either side ends the pair even if the permission returns. Completed originals remain intact.

All ten cases passed alongside the four original retirement tests on local PostgreSQL 17. The fourteen standalone Buddy and Roam cases also passed. A separate run installed all four proposed booking fixtures together in disposable clones and passed the nineteen standalone and capture cases.

No migration was installed on a shared server. The proposal leaves a stopped registration for review. Before promotion, implement a fresh registration path and a booker notice, verify the full worker path across the deadline, exercise simultaneous revocation and payment activity under contention, and prove safe recovery of ambiguous effects with real worker restarts. An operator still needs a supported path to resolve the retained pair. Keep the release plan unchanged until those cases and the rollback are qualified.

The native write tests exercise Buddy execution and confirmation plus Roam reservation and submission with the existing payer evidence check active. Each write succeeds with a valid synthetic lease. Each refuses a missing lease, a lapsed lease and an expired original deadline. The tests simulate elapsed time in a rolled-back transaction. They do not exercise calls to an external provider.

A changed Roam coordinator now also ends the members' approval of an unsent pair, including a pair that stopped earlier and one held for reconciliation. Expiry, a renewal of the same coordinator and the Buddy contract leave it in place. See [the rule and what is still open](owner-decisions-20261222.md#coordinator-changes-end-the-members-approvals).
