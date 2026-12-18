# A confirmed withdrawal, then a capture: closed

Roadmap 132, and the withdrawal part of 78. Branch `claude/rc-capture-withdrawal`,
base `f65e455f8db44881cd80e578f44f2b785ead9122`.

**Before.** A worker claims a capture and stalls. The payer withdraws in another session
and is told it is withdrawn. The worker wakes up and takes USD 12.00. It happened through
all four ways a payer can withdraw.

**After.** While a claimed capture has no outcome on record, none of the four confirms the
payment withdrawal. The payer sees that the capture is pending. A withdrawal that comes
before the claim works as it did.

This is proved on throwaway PostgreSQL databases with synthetic people and a synthetic card
processor. Migration 4385 is **not deployed anywhere**, and its number is provisional.

## Who owns what

| Step | Owner | Where |
| --- | --- | --- |
| Approval, and taking it back | Trips | `trail_review_action` → `trail_review_action_4097` |
| Permission for one payment, and its withdrawal | Payments | `trail_fare_instruction` → `trail_fare_instruction_internal` |
| The claim before a capture | Payments, under Trips' funding lock | `trail_claim_fare_capture` → `trail_claim_funded_fare` → `trail_fare_instruction_internal('claim')` |
| The capture | The API request that claimed it | `settleFare` in `trailFareAuthority.ts`. No separate payment worker exists. |
| Cancellation | The carrier allows it, then Payments cancels at the processor | `request_void` |
| The outcome on record | Payments | `trail_fare_observations`, append-only, written by whoever reads the processor next: the same worker, the payer's history, or the webhook |
| The final receipt | The payment journal, from the webhook | one `trail_fare` transaction per capture |

The claim and the withdrawals already shared a lock, the trip's advisory lock 4104 (the
review did not take it). What was missing was the fact: a claimed capture left nothing a
withdrawal could see.

## The contract (4385)

1. The claim says what it is for. A capture's claim sets `capture_claimed_at` in its own
   transaction, before the processor is asked. The mark is never cleared.
2. The capture is settled only when an observation says money was captured or the payment
   was canceled. A lost reply, a dead worker, or a release that was only asked for settles
   nothing.
3. `trail_fare_capture_pending` is the one definition of "claimed and not settled". Trips
   and Payments both ask it, holding lock 4104, which the review now takes before its own
   row as the claim does.

| The payer does this while a capture is pending | Answer |
| --- | --- |
| Withdraws the fare permission | 409, nothing written |
| `withdraw_payment`, `decline_payment` in the review | 409 "This payment is already being taken…", nothing written |
| `withdraw`: takes back the whole review | Facts and approval go at once, as always. The answer is `{"withdrawn":false,"constraints_withdrawn":true,"payment":"capture_started"}` |
| Opens the payment history | `capture_pending: true`, `withdrawn: false` |

The way out is always one of two existing actions: capture again (same processor key, so it
cannot charge twice), or have the carrier release the booking, which cancels the payment at
the processor. After that every door answers as it did before.

A worker from before 4385 needs no change. It does not say what it claims for, so its claim
counts as a capture once the payment has been seen held, which every capture needs. A hold
that such a worker places twice is therefore counted too.

## Reproduction

On the base revision's own code, tests and database, unchanged:

| Case | Answer to the payer | Then captured |
| --- | --- | --- |
| I7, fare permission | `{"withdrawn": true}` | 1200 |
| F8, review payment withdrawal | accepted, `payment_decision: withdraw_payment` | 1200 |

`suite.sh before` fails unless both still go wrong there. The current suite repeats it on
the old definitions for all four doors (N1).

The unapplied pair `proposals/trail_withdrawal_fence.sql` and `trail_review_withdrawal.sql`
closes those two cases and leaves three open (N2, each ending in 1200 captured): taking back
the whole review; a capture claimed under an earlier quote of the same request; and a release
that was asked for and not carried out. 4385 replaces the pair. Both files stay as they are,
as inputs to N2.

## What is tested

`src/test/db/trailWithdrawalFence.db.test.ts` and `trailPaidInterruptions.db.test.ts`.
Workers are separate processes with their own PostgreSQL sessions. Captures are counted from
the processor's file, not from what a worker says.

| Asked for | Cases |
| --- | --- |
| Two sessions, explicit synchronization | F1, F2, F8, F14: the capture is held before the claim or before the processor. F3, F15: both sessions wait on the same lock, in both orders, at every door. F16: an uncommitted withdrawal holds the claim back, and decides it by committing or rolling back |
| I7 and F8 required | No longer `todo`. `suite.sh after` also fails if either is missing |
| Worker death before and after the provider reply | F4, F5, F17, F18, I1 to I4 |
| Processor outside the worker, kept across a restart | `helpers/persistentPaymentProcessor.ts`: every call is synced to a file before it is answered, and a restart rebuilds from the file and checks each recorded answer |
| Duplicate and reordered deliveries, replay | F18, the schedules, I2 |
| Retry after a restart | F17, F18 |
| Old dispatchers | F21, F22, I5 and the schedules, with a worker that sends no purpose, and in CI with the base revision's real worker |
| Generated schedules | S1 on the candidate. S2 on the old definitions: seed 4385, path `1:0:0:0`, shrunk to *capture held before the processor; fare withdrawal*. That schedule is saved and replayed in both |
| Installation, rollback, drain | F7, F9 to F13, `roundtrip.sh` |
| Roles | F23, and the migration's own checks of every grant |
| Old implementation still wrong | N1, N2, S2 |

A schedule run fails if fewer than one in five schedules actually asks for a withdrawal
while a capture is unresolved, so it cannot pass by missing the window.

## Run it

CI runs all of it: workflow **Capture and withdrawal** (`rc-capture-withdrawal.yml`). By hand,
on a throwaway local server whose database `portava_local` was built with
`LOCAL_DB_TO=4385 bash scripts/local-db/up.sh`:

```sh
bash docs/qualification/rc-capture-withdrawal/roundtrip.sh postgresql://postgres@127.0.0.1:54329 evidence
bash docs/qualification/rc-capture-withdrawal/suite.sh after artifacts/api-server postgresql://postgres@127.0.0.1:54329/fence_after evidence
```

`TRAIL_SCHEDULE_SEED` and `TRAIL_SCHEDULE_RUNS` search elsewhere.

## Rolling out and back

[DRAIN.md](DRAIN.md), with the read-only [preflight.sql](preflight.sql). The rollback restores
both definitions and their grants exactly. `roundtrip.sh` compares the whole schema with one
that never had 4385, and the kept column is the only difference.
