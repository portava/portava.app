# A confirmed withdrawal, then a capture: closed

Roadmap 132, and the withdrawal part of 78. Branch `claude/rc-capture-withdrawal`, started
from `f65e455f8db44881cd80e578f44f2b785ead9122`. The migration, its tests and the fixes from two
reviews are in `rumazi/master-v2-upgrade`. The last follow-up changes no SQL: it stops offering
a payment that would be refused, says why, and adds cases F31 to F33.

**Before.** A worker claims a capture and stalls. The payer withdraws in another session
and is told it is withdrawn. The worker wakes up and takes USD 12.00. It happened through
all four ways a payer can withdraw.

**After.** While a claimed capture has no outcome on record, none of the four confirms the
payment withdrawal. The payer's screen says that the payment was started and may still go
through. A withdrawal that comes before the claim works as it did.

**Payments of a Trail only**: its fares and the bookable services at its stops. Buddy bookings are
paid through another system and are not covered, also on a trip that has a Trail ([Scope](#scope)).

This is proved on throwaway PostgreSQL databases with synthetic people and a synthetic card
processor. No real processor is configured. Nothing here applied migration 4385 to a hosted
database, and CI applies migrations only from `main`.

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
| Withdraws the fare permission | 409 "This payment is already being taken…", nothing written |
| `withdraw_payment`, `decline_payment` in the review | 409 "This payment is already being taken…", nothing written |
| `withdraw`: takes back the whole review | Facts and approval go at once, as always. The answer is `{"withdrawn":false,"constraints_withdrawn":true,"payment":"capture_started"}` |
| Opens the payment history | `capture_pending: true`, `withdrawn: false`. If what was approved has changed, also `can_capture: false` with `capture_blocked` (below) |

### The way out

| | Open when |
| --- | --- |
| The payer captures again. The processor key is the same, so it cannot charge twice | Only while everything the payer approved still stands |
| The carrier releases the booking and the payer asks for the release, which cancels the payment at the processor | Always, if the carrier agrees |
| The processor ends the hold by itself, and its webhook or the payment history brings that back | When the processor does |

The first one closes for good when anybody shares their limits again, the payer takes the
whole review back, the split is changed, the fares are quoted again, the review is replaced,
or the deadline passes.
If the capture never reached the processor, the payer then waits for the carrier or the
processor, and every withdrawal is refused until one of them acts (F27). The money was just as
stuck before 4385. What is new is that the payer is told so and no longer told "withdrawn".

The payment history says why a payment that is still held is not offered. It compares what the
payer approved with what the review says now, as the claim does (F31):

| `capture_blocked` | When | For good? |
| --- | --- | --- |
| absent, `can_capture: true` | What was approved still stands | |
| `terms_changed` | The review carries other terms: limits shared again, the split changed, the fares quoted again, the whole review taken back | Yes |
| `expired` | The deadline passed | Yes |
| `not_now` | An approval is missing, somebody's calendar moved, or the review cannot be read: replaced, the trip closed, or a block or suspension in the party | Not always, so it is not called final |

The payer also reads what ends the hold: it expires, or the carrier releases it and the payer asks
for that. The wording for `not_now` does not say which cause it is, because one of them is that
somebody blocked somebody. A payment whose permission was withdrawn says that instead.

This is a reading, not a promise. The claim still decides, and it can refuse for a reason the
history does not look at, such as a traveler's budget or the carrier's own record. If the review
cannot be read because of an error, history remains visible and the payment action is
temporarily unavailable. Refreshing the history checks the review again.

Before a hold is placed the same checks apply to the offer to place one. A refusal sets
`can_place_hold` to false and supplies `hold_blocked` with the corresponding reason from the
table. The screen explains why a new hold is unavailable without claiming that funds are
already held. The checkout and capture commands still check the current terms independently.

### Scope

- **Trail payments, not Buddy bookings.** 4385 covers `trail_fare_*`: the fares, and the flights,
  stays, activities and transport booked at a Trail's stops. A Buddy booking is paid through
  `bookingPayments/checkout.ts`, which asks the processor to capture automatically: there is no
  separate capture for a withdrawal to race, and no mark. What a payer may be told when cancelling
  such a booking while its payment is being confirmed was not examined here (decision 7).
- **One payment.** A review that replaces another asks for its own payment. Its withdrawal is
  about that one and is answered normally while the old payment is still being taken. The old
  payment stays protected at every door that names it (F24). Another booking on the same trip is
  not held back (F25).
- **Not withdrawals.** `share`, `withdraw_attendance` and `decline_attendance` still answer 200
  during a capture. They never say that a payment was withdrawn, and the payment stays pending (F26).
- **Old API processes.** The database holds them to the rule, but their payment history can call
  a payment withdrawn while a capture can still land (F19, with the real older worker). None may
  run after the installation: [DRAIN.md](DRAIN.md).
- **This API without 4385** refuses to open, hold or capture a payment before the processor is
  asked (F29). Withdrawal, history, release and webhooks are let through (`capabilityRegistry.test.ts`).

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
| Two sessions, explicit synchronization | F1, F2, F8, F14: the capture is held before the claim or before the processor. F3, F15: both sessions wait on the same lock, in both orders, at every door. F16: a claim waiting behind a withdrawal is decided by its commit or rollback |
| I7 and F8 required | No longer `todo`. `suite.sh after` also fails if either is missing |
| Worker death before and after the provider reply | F4, F5, F17, F18, I1 to I4 |
| Processor outside the worker, kept across a restart | `helpers/persistentPaymentProcessor.ts`: every call is synced to a file before it is answered, and a restart rebuilds from the file and checks each recorded answer |
| Duplicate and reordered deliveries, replay | F18, the schedules, I2 |
| Retry after a restart | F17, F18 |
| Recovery when capturing again is no longer possible | F27: the review taken back, limits shared again, fares quoted again; ended by the carrier or by the processor |
| A capture that fails while its worker lives on | F32: the processor refuses it, or takes it and neither its answer nor the next read arrives |
| A cancel that reaches the processor after the capture | F33: the payer's row says captured, and the carrier's credit returns the money |
| A payment is offered only while it can be taken | F31, F27, and S1 compares the offer with the claim's answer |
| Scope | F20, F24, F25, F26 |
| Old dispatchers | F21, F22 and the schedules with a worker that sends no purpose; those, F19 and I5 in CI with the base revision's real worker |
| Generated schedules | S1 on the candidate. S2 on the old definitions: seed 4385, path `4:0:0:0`, shrunk to *capture held before the processor; fare withdrawal*. That schedule is saved and replayed in both |
| Installation, rollback, drain | F7, F9 to F13, F28 (the preflight's own SQL), F29, `roundtrip.sh` |
| Roles | F23, and the migration's own checks of every grant |
| Old implementation still wrong | N1, N2, S2 |

A schedule run fails if fewer than one in five schedules actually asks for a withdrawal
while a capture is unresolved, so it cannot pass by missing the window. Whether a capture is
unresolved is worked out from what the schedule did and from the recorded outcomes, and the
database's own answer is compared with that.

In the app, `TrailFarePayments.component.test.tsx` and `WholeTrailReviews.component.test.tsx`
cover what the payer reads: a started payment, a withdrawal refused because of it at each
button, any other refusal, each reason why a held payment is not offered, and a release that met a
payment already taken.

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

## Open decisions

Nothing below was decided here. Each line says what happens today.

1. **A capture that was claimed and never sent, after the review moved on.** Nobody but the
   carrier or the processor can end it. Should the payer, or an operator, be able to cancel the
   hold without the carrier?
2. **Taking back the whole review during a capture.** The limits go at once and the payment
   part is answered as not withdrawn. The alternative is to refuse the whole request.
3. **A replaced review.** The old payment's capture does not hold back the new review.
4. **An earlier quote of the same request.** Its pending capture does hold back
   `withdraw_payment` and `decline_payment` for the new quote. The new payment's own fare
   permission can still be withdrawn.
5. **A confirmed withdrawal leaves the processor's hold in place** until the carrier releases
   it or it expires. A worker that stalled while placing a hold can still place it afterwards.
   Neither takes money.
6. **Leaving a trip, cancelling it or replacing the review** during a capture makes no statement
   about the payment.
7. **Buddy service payments** are outside this contract. Should a Buddy booking on a trip with a
   Trail follow the same rule, that no cancellation is confirmed while its payment has no outcome?

## Known limits

- The migration's header names two ways out and does not mention when the first one closes. The
  table above is right. The file is pinned by its hash, so the comment stays.
- A hold that a worker from before 4385 claims twice counts as a capture.
- The processor is synthetic. A real one's capture timeout, hold expiry and webhook delay have
  not been measured. No device was used.
- 4385 pins the definitions it replaces. A later migration that changes the same two functions
  has to be rolled back before 4385 can be.
