# Booking recovery and payments: capture, refund and reconciliation proposal

2026-12-22. Branch `claude/rc-booking-payment-integration-draft`, from release `e36764455`.
For review by the capture and Trail payment owner (Chat 1), the refund and Finance owner (Chat 2) and Codex.
Chat 08 reviews independently before anything is integrated.

This is a proposal. Nothing here is installed, numbered or registered. No existing file was changed:
not migration 4395 or its rollback, not the payment services, not the Finance code or tests, not the
rehearsal fixtures. Every run used a disposable PostgreSQL database and rows written by the tests.
No provider was called and no money moved.

## 0. Status after the owner's decisions and the Finance review (2026-12-22, later)

The owner decided:

1. **Double charge.** A second payment attempt is blocked while the first is unresolved with the
   provider. This is a release blocker. Section 2 is the proposed database rule for it.
2. **Duplicate captures.** An auditable way to resolve them is required before a payout or replacement
   hold is released.
3. **Co-host changes.** The missing notice is a release blocker for the reconfirmation rule: an admitted
   party must have a meaningful chance to answer before its time runs out. (Booking-recovery notes.)
4. **Refunds.** Declining changed terms earns a full refund, also after the booking has started. The
   cause of the cancellation is stored explicitly so the refund rule can be applied reliably.

Finance (Chat 02) reviewed sections 3 and 4. Its note is private because it describes open faults.
What it changes here:

- **Section 2** no longer depends on the one-capture rehearsal. It is tested alone on the release and
  together with the rehearsal.
- **Section 3 said too much about what happens by itself.** The corrected rows are marked. A stored
  cause has to reach further than the refund rule: the automatic return of earlier money, the sweep
  that finds it after an interruption, the booking states that count as cancelled, and the trust
  record of an ordinary traveller cancellation all have to know it. Finance owns that work.
- **R3 is answered: no.** No path returns only a price difference.
- **R4.** Finance prefers the first way (the late attempt carries its capture) and reports that the
  one-capture rehearsal has to change before it is numbered. That is for Codex and Finance.
- Finance wrote much of the Finance code, so its review is not the independent reconciliation review
  the owner asked for. That is still open.

No ownership moves: Chat 01 owns payment execution and capture, Chat 02 owns refunds and Finance,
Codex owns migrations and numbering.

## 1. What I found, in short

1. **Booking recovery never needs to talk to a payment provider.** The installed payment services
   act on the state of the booking: a cancelled Buddy booking ends its open payments, and refunds what
   was taken where the rules return it without a request (`cancelledBookingStop.ts`, `openAttempts.ts`,
   `refunds.ts`; see section 0 for the limits). The interface I propose is therefore the booking's own
   state, with its cause, and nothing else. No new ledger, queue or reconciliation table for refunds.
2. **A Roam outing has no payment.** Roam stores no price, currency or fee
   (`bookingDecisions.db.test.ts`, "price decision: a Roam outing stores no price or currency").
   A party that declines a change of co-hosts, or whose reconfirmation runs out, has nothing to be
   refunded in standalone Roam. The refund rules of 2026-12-22 bind only where a Buddy booking or a
   Trail fare is involved.
3. **One capture gap is open in the database, and I propose SQL for it** (section 2): a second
   attempt can be opened and charged while an earlier one is still open with the provider.
4. **Two reconciliation cases have no way to be closed** (section 4): a reported duplicate capture, and
   the attempt it leaves open.
5. **Three refund rules need the payment owners' decision on where they attach** (section 3). I did
   not write financial logic for them.

## 2. Capture protection (for Chat 1)

Files: `artifacts/api-server/src/test/db/fixtures/bookingCaptureOutcomeProposal.sql`, its rollback
`bookingCaptureOutcomeRollbackProposal.sql`, and `bookingCaptureOutcomeProposal.db.test.ts`.
The proposal stands on its own and does not change Codex's `bookingCaptureRehearsal.sql`. The table
compares the rehearsal alone with the rehearsal plus the proposal; the proposal alone is below it.

| Case | Under the one-capture rehearsal today | With the proposal |
| --- | --- | --- |
| Duplicate capture for one booking | refused, `booking_already_captured` (Codex's tests) | same |
| Two captures at once | one stored (Codex's tests) | same |
| Capture answer lost, charge sent again under its key or as a new attempt | refused, one attempt, one capture | same |
| Attempt opened twice under its key | one row (`rbbp_key_once`) | same |
| Provider confirms late, on the open attempt | lands on that attempt once | same |
| The same confirmation written again as a bare update | refused by the installed dispute fence (4344) | same |
| Capture lands after the traveller cancelled | kept on its attempt; the booking stays cancelled; no new attempt can be opened | same |
| **Second unpaid attempt while the first is still open** | **opened and then charged. The first then lands as a reported duplicate: the traveller paid twice** | refused, `earlier_payment_outcome_required` |
| Money taken outside, written as an attempt with its capture, while another attempt is open | recorded | recorded; the rule does not act on it (corrected, see below) |
| Two first attempts at once | not run; nothing in the rehearsal orders two inserts that capture nothing | one stored |
| Unexpected provider duplicate | kept as a private report, payout and replacement held (Codex's tests) | same |

The rule is the checkout service's own, `mayStillBeTaken` in `openAttempts.ts`, term for term:
nothing captured, and either a provider cancellation is owed, or the attempt is not cancelled and has an
intent or is still `creating`. Checkout already resumes such an attempt or answers
`provider_cancel_owed`. The proposal applies the same rule to every insert of an attempt that records
no captured money, so no route and no SQL can skip it.

Corrected after the independent review: the first version acted on every insert, also one that
records money already taken. Such a capture then left neither an attempt nor a report. The rule now
acts only where the new attempt has captured nothing. It stops an attempt from being opened; it
cannot stop a capture that happens outside, and it never refuses the record of one.

The proposal alone, on the release as it is (seven tests): it installs without the rehearsal; a second
attempt is refused while the first is open and the first's late confirmation is stored on the first;
a second attempt is taken once the provider has ended the first; two first attempts at once leave
one; a paid booking takes no further unpaid attempt, also after a full refund
(`booking_already_captured`, as checkout answers `already_paid` or waits for reconciliation); and
money the provider took on an attempt that exists is always recorded, because the rule acts on INSERT
only. The paid-booking part was added on Finance's suggestion after its review.

Compatibility, for Chat 1 to confirm:

- I read `checkout.ts` and found no path that opens a new attempt number while an earlier attempt may
  still be taken. I did not run the payment service suites against the proposal. If any flow inserts
  the new attempt before ending the old one, it will now be refused.
- A failed attempt whose intent the provider has not ended counts as open, as in the service.
- Trail fares use their own tables (`trail_fare_*`, 4395). The proposal does not touch them.
  `trailPaymentCancellation.db.test.ts` (K1 to K5) already covers a cancellation racing a capture there.
- Rollback: drops one trigger and two functions. It holds no state, changes no row and needs no pause.
  A pair of attempts opened while it was rolled back is not undone by applying it again; the late one
  is still reported as a duplicate (tested).

## 3. Refund recovery (for Chat 2)

The owner's rules of 2026-12-22 for a host- or platform-initiated material change, and where each
lands in the installed code. "Covered" means an installed mechanism and an existing suite; I did not
repeat those suites.

| Rule | Where it lands today | Open |
| --- | --- | --- |
| Authorized, not captured: void | Every open attempt is ended at the provider when the booking is cancelled, asked again until the provider confirms (`openAttempts.ts`, `provider_cancel_owed`; `rabRefundRequests` Q1 to Q3) | **Corrected:** only for the states the payment services count as cancelled. A reconfirmation that runs out must end in one of those; R2 |
| Captured: refund the eligible amount to the original method | `requestBookingRefund` by rule; `rab_refund_position` | **Corrected:** not always by itself. Money paid before a traveller's cancellation goes back on request. R1, R2 |
| Outcome unknown: reconcile before any further financial step | checkout refuses (`provider_cancel_owed`); section 2 adds the database rule | see section 4 |
| Refund fails or its answer is lost: keep a durable pending record, retry safely | `rent_buddy_payment_refunds` states, `:again:` keys (`rabFailedRefunds`, 49 tests; `rabRefundByHand`, 25) | none found |
| Duplicate refund callbacks | unique refund reference and key; `rabRefundReconciliation` ("the provider's event first…") | none found |
| Partial refunds, then retries | `rab_refund_position` (owed, open, again); `rabFailedRefunds` | none found |
| Traveller reconfirms unchanged financial terms: no second charge | reconfirmation writes no payment row; one capture per booking | none |
| Price increase: explicit approval before collecting more | a new price is a superseding offer; a reservation or attempt for another amount is refused (`fresh_payer_approval_required`, `appointment_payment_review_required`) | none at the database |
| Price decrease: refund the difference if captured | **Corrected:** no path returns only the difference. A cheaper offer means release, full refund and a new charge | R3 |
| Traveller declines the changed terms: full refund, no penalty | **Corrected:** by itself only when the Buddy cancels | R2 |
| Reconfirmation expires: full refund, no penalty | nothing cancels a paid Buddy booking on a Roam expiry | R2 |
| Another payer's charge is under way or done: no automatic refund | Trail: `trail_mixed_recoveries` goes to review | for Chat 1, section 5 |

**R1. The database records no refund obligation of its own.** After a capture lands on a cancelled
booking, `rab_refund_owed` is 0 and no refund row exists (tested). The refund is decided by the
cancelled-booking stop and its sweep. Answered by Finance: yes, the Finance report lists a cancelled,
declined or expired booking that still holds money no standing refund asks for
(`rabReplacementFinance`). Somebody has to run the report; nothing raises an alarm.

**R2. A cancellation carries no cause.** The refund rule is chosen from the booking's status and
times: the Buddy cancelled, or the traveller cancelled before the start. A traveller who cancels
after the start because the terms were changed, or whose reconfirmation ran out after the start, falls
to `support_decision`, where a person decides. The owner's rule is a full refund without penalty.
Proposed: the write that cancels the booking also stores why (`material_change_declined`,
`reconfirmation_expired`), and `refundRule` treats those as `provider_cancelled`. This changes a
payment service and needs a column, so I did not draft it. Until then these cases go to support, which
is safe and slower.

Decided by the owner: the cause is stored explicitly, and the refund is full also after the start.
Finance agrees and adds that the server must set the cause from the recorded change or expiry, never
from the free-text cancellation reason, and that the cause has to reach the four places named in
section 0. Open with the owner, from Finance: who bears a full refund when part of the service was
already delivered.

**R3. Price decrease.** Answered by Finance: 4317 settles service delivered in part, not a price
difference, and nothing returns only the difference. Finance recommends release, full refund and a
new charge as the rule for now, with a test at a lower price (the existing test uses the same price).
This differs from the owner's wording "refund the difference", so it needs the owner's word.

## 4. Financial reconciliation

How booking recovery and the payment systems should meet:

- **Booking recovery writes booking state only.** It releases places, ends jobs and reservations, and
  moves a party to confirm again. It never writes a payment, refund, report or ledger row.
- **Payments read booking state.** A cancelled booking is the order to stop its payments; it is stored
  in the same write, so an interruption loses nothing (`cancelledBookingStop.ts`).
- **Places are released without waiting for money.** A Roam release and a Buddy hold release do not
  depend on any payment row. A refund that arrives after the release changes nothing in the booking.
- **Unresolved obligations stay where they are visible**, and are not expired by a booking timer.

Cases an operator must be able to see, and what is missing:

| Case | Seen where today | Missing |
| --- | --- | --- |
| Reported duplicate capture | `rab_duplicate_capture_reports`, service role only; payout and replacement held | **No way to close it.** The report has no outcome, and the hold on payout and replacement never lifts |
| The attempt a duplicate leaves behind | stays `processing`, captured 0, though the provider took the money | **It counts as open for ever** (`mayStillBeTaken` stays true). I did not trace what checkout then does with it; with section 2 every later attempt for the booking is refused. It needs the same closing step |
| Refund of a duplicate | refund reason `duplicate` exists | a refund is tied to an attempt and cannot exceed what that attempt captured, and this attempt shows 0 |
| Captured payment on a cancelled booking, no refund yet | R1 | confirmation that Finance lists it |
| Refund failed, pending or made by hand | `rab_refund_reconciliations`, Finance report | none found |
| Roam job closed for review | job state `needs_review` | no notice to the booker (not financial; in the booking-recovery notes) |
| Paired recovery with one side done | `trail_mixed_recoveries` review states; Codex's paired rehearsal | section 5 |

Proposed closing step for the first three, for Chat 2 to shape: an operator command in the pattern of
`rab_reconcile_refund` (operator, reason, time seen, evidence, snapshot), which records what happened
to the duplicate money and ends the left-over attempt. Two ways to return the money, both inside the
existing tables: let the late attempt carry its capture so the normal refund runs against it while it
stays unpayable, or refund by hand at the provider and name that refund in the report. I recommend
the first, because the refund then follows the tested path. I did not draft it: it changes what the
capture rehearsal stores.

Decided by the owner: an auditable resolution is required before a payout or replacement hold is
released. Finance agrees with the first way and reports that the one-capture rehearsal cannot carry
it as it stands, so the rehearsal has to change before it is numbered.

Safe retry: every step above is keyed. A capture, an attempt, a refund request and a reconciliation
each have a unique key or reference, and sending one again stores nothing more (section 2, and the
suites named in section 3).

Rollback: the capture proposal's rollback changes no row. The booking-recovery rollback (branch
`claude/rc-booking-recovery-migration-draft`) contains no statement on a payment, refund, report or
ledger table. Neither restores a booking, a reservation or an approval.

## 5. Paired Roam and Buddy recovery (for Chat 1)

Not run by me. From the code and Codex's paired rehearsal: an unexecuted pair expires 15 minutes after
its original enqueue time; a pair with one side executed or a payment under way goes to review and is
never expired or retried automatically. Questions:

1. When the Roam side of a paid pair is released because the party declined or ran out of time, what
   cancels the Buddy side, and with which refund rule? Under R2 it would be a full refund.
2. Is a second payer's fare under 4395 left untouched in that case, as the owner requires?
3. `trailPaymentCancellation` covers a cancellation racing a capture. Is there a case for a
   reconfirmation that expires while a fare capture is pending?

## 6. Verification

Local PostgreSQL 17.11 with PostGIS, a disposable cluster, each suite in its own cloned database:

| Suite | Tests | Result |
| --- | --- | --- |
| `bookingCaptureOutcomeProposal.db.test.ts`, rehearsal as it is | 4 | 4 pass (one documents the gap) |
| `bookingCaptureOutcomeProposal.db.test.ts`, with the proposal, rollback and second install | 8 | 8 pass |
| `bookingCaptureOutcomeProposal.db.test.ts`, the proposal alone on the release | 7 | 7 pass |
| `bookingCaptureRehearsal.db.test.ts` (Codex, unchanged) | 5 | 5 pass |

PostgreSQL 16 (hosted CI), run 51041061413 at `dc9b2431b`: all four database shards pass with no failed
or skipped test. The capture suite as it stood at that commit (11 tests, the first two groups) passes
in shard 1/4, Codex's capture tests in shard 2/4. Typecheck and static checks pass. The run's verdict is a failure because of two jobs that this branch does not touch and that fail the same way on both of my branches: the api-server unit suite has 5 failing tests (they name Safe Return, Telegraph conversation memory and roster files) and the mobile suite has 2 skipped tests where none is allowed. They come with release `e36764455`.
The independent review ran the same 11 tests on a local PostgreSQL 16.15: 11 of 11. The tests of the
proposal alone and the corrected rule were added after those runs and have no PostgreSQL 16 result yet.

Known fault, found by the capture owner and not corrected on this branch: two presses of checkout
at once. The rule answers before the unique key does, so the second press gets the rule's error and
the service answers "unavailable" where it answered "payment in progress" before. No double charge
arises either way. The correction is to leave a row with the same key, or the same attempt number,
to the unique constraints. The capture owner is replacing the body of `rab_one_open_attempt` on its
own branch, with this correction and with room for one charge tied to an accepted higher price, and
keeps the function's and the trigger's names. Further changes to the rule are the capture owner's.
The rule also does not report bookings that already hold two open attempts when it is installed; a
count before installing would.

Before either capture rule is adopted, the existing payment suites have to run with it installed.
The independent review ran some of them and found that the one-capture rehearsal, as it stands,
stops an automatic refund that works today (a second payment taken after a cancellation), and that
two existing tests write rows by hand that the rules forbid. The closing step for a reported
duplicate is therefore a condition for the one-capture rule, not a follow-up. Details are with Codex.

## 7. Not done

- No financial logic: no refund is issued, no cause column, no closing step for duplicates.
- The payment service suites were not run against the capture proposal.
- No refund or Finance test was added; the existing suites named above cover those paths.
- Nothing about Trail fares was run.
- An independent financial reconciliation review is still required before release, as the owner asked.
