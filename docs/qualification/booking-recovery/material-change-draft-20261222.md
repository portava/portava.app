# Changed terms of a confirmed Buddy booking: booking-side draft and policy tests

2026-12-22. Branch `claude/rc-booking-recovery-migration-draft`. For Codex, the capture and payment
owner (Chat 01), Finance (Chat 02) and Chat 08's independent review.

A draft. Nothing is installed, numbered or registered, and no existing file was changed. The SQL is
with the disposable test fixtures, outside the migration directories. No payment, refund, journal or
report row is written by it, and no provider is called.

## 1. The owner's decisions this draft follows

1. **Expiry is declining.** A reconfirmation that runs out is treated as declining a qualifying change:
   the reservation is released and the full refund is started without a request.
2. **A change the traveller asked for.** Declining it restores the original booking, which then follows
   its original cancellation policy. A later change imposed by the Buddy or the platform restores the
   full refund.
3. **Service delivered in part.** The traveller gets the full eligible refund, the Buddy keeps the pay
   for service legitimately completed, the platform bears that portion, and undelivered amounts are
   reversed. Misconduct or deliberate non-performance is reviewed separately.
4. **A lower price.** Only the difference is refunded. The reservation and the payment stay. An
   uncaptured authorization is reduced where the provider supports it, a captured payment is refunded
   in part. A lower price alone never releases the reservation and never needs a new charge.

5. **An ordinary cancellation while an imposed change is open** counts as declining the change: a full
   refund (decided 2026-12-22, later).

6. **The agreed price is kept apart from its payment** (decided 2026-12-22, later still). The booking
   tells apart the price first agreed, the latest accepted price, a proposed price that waits for
   consent, superseded prices, and the payment status of each. An agreed increase that was not paid is
   never treated as collected. Finance says what is outstanding; the capture owner authorises and
   takes the money. A higher price needs the traveller's fresh consent. A reduction the Buddy
   authorises may apply by itself and cannot authorise a new charge. A reduction the traveller asks
   for needs the Buddy. A service must not start while a reconfirmation or a further payment is
   open. A stale approval or payment callback never activates a superseded price.

Requirements: no duplicate refund, capture or release; the original price, the revised price, who
initiated the change and the refund reason are kept; a failed refund stays recorded for retry and
reconciliation; repeated changes never extend a reconfirmation deadline; concurrent expiry, decline,
payment completion and refund retries are tested.

## 2. What the draft is

`artifacts/api-server/src/test/db/fixtures/bookingMaterialChangeProposal.sql`, with its rollback
`bookingMaterialChangeRollbackProposal.sql` and `bookingMaterialChangePolicy.db.test.ts` (38 tests, all
expected to pass; no test in it is an expected failure).

Revised after Finance read the first version (section 8).

| Object | What it holds or does |
| --- | --- |
| `rab_material_changes` | one window per booking at a time: who is answerable (Buddy, platform, traveller), original and revised price, one deadline, the outcome, the cause, the refund basis and reason |
| `rab_material_change_steps` | every change made in a window, in order, each under a key stored once |
| `rab_material_change_open` | records a change. Opens a window, or adds to the open one without moving its deadline, or records a lower price at once |
| `rab_material_change_answer` | the traveller accepts or declines. At or after the deadline the answer is too late. An acceptance names the step the traveller saw; if the terms moved since, it is refused (`terms_changed`) |
| `rab_material_change_expire_due` | the sweep: closes every window that has run out |
| trigger `zz_rab_material_change_on_cancel` on `rent_buddy_bookings` | ends the open window when the traveller cancels the ordinary way. It writes these records only; it never changes the booking or refuses the cancellation. The one object the draft adds to an installed table |
| `rab_material_change_payments` | the payment status of each accepted or applied price, as a history that is only added to: `pending`, `processing`, `paid`, `awaiting_finance`, `not_required`, `refund_due`, `superseded` |
| `rab_material_change_payment` | the payment owners report on one price, each report under a key stored once. The capture owner reports an attempt, its failure and the capture; Finance confirms that nothing is owed. It works out no amount |
| trigger `zz_rab_material_change_start_gate` on `rent_buddy_bookings` | refuses the start of a service while a change waits for its answer or a price for its payment. It reads these records only, so a booking without any is never refused. The second object the draft adds to an installed table |
| `rab_material_change_refund_basis` | what the payment owners read, one row per decided change: outcome, cause, who was answerable, `full` / `difference` / `original_policy` / `none`, the price before, the price it is measured from, the two differences, whether the price is the latest accepted or superseded, its payment status and last report, the traveller's acceptance that covers it, and the caller's reference |
| `rab_material_change_price_state` | one row per booking: the price first agreed, the latest accepted price and its payment status, a proposed price with its step and deadline, how many prices were superseded, and why the service cannot start |

Rules, each tested:

| Rule | Outcome recorded |
| --- | --- |
| Imposed change, declined in time | booking cancelled once with cause `material_change_declined`; basis `full` |
| Imposed change, not answered by the deadline | the sweep cancels with cause `reconfirmation_expired`; basis `full`; nobody has to ask |
| Answer at or after the deadline | too late; the same expiry |
| Traveller's own request, declined or run out | `restored`; the booking is untouched; basis `original_policy` |
| Imposed change while the traveller's request is open | the window becomes an imposed one, on the same deadline. A later request of the traveller's does not take it back |
| Further changes in an open window | the deadline never moves later, whoever makes them and whatever window they ask for. A direct write that moves it later is refused |
| A higher price is accepted | payment status `pending`. The price is the latest accepted one; it is not counted as paid until the capture owner reports `paid` |
| A new price while an earlier one is not paid | the earlier one becomes `superseded`, with what replaced it and the status it had. The new price is measured from the last price with no open payment, never from the unpaid one |
| The booking is cancelled, by anybody | every price that still waited for its payment becomes `superseded` |
| A report for a superseded price | activates nothing. A capture is kept as it came (`late_paid_reference`), for Finance to reconcile; anything else is refused and names the price in force |
| An acceptance of terms that have moved since | refused; the window stays open with its deadline |
| Start of the service with an answer or a payment open | refused (`booking_start_blocked`) |
| The traveller cancels the ordinary way while an imposed change is open | the window ends in the cancellation's own transaction as `declined`, cause `material_change_declined`, basis `full`; nobody waits for the deadline. If the window had already run out, it is the expiry it already was |
| The traveller cancels while their own request is open | the window ends as `restored`; the original policy applies |
| Imposed change that is declined or runs out after the booking has started, or after it was ended in a way that is not the traveller's cancellation | nothing is cancelled or written over; outcome `needs_review`, basis `review`, cause and answerable party kept. A full basis cannot be stored for it |
| Acceptance for a booking that has started or ended | refused; the window stays and runs out |
| The traveller's own request | recorded only with the Buddy's user named as agreeing. Without it: `buddy_agreement_required`. The agreement is stored |
| Lower price, nothing else changed | recorded at once as `applied`; basis `difference`, reason `price_decreased`; no deadline; booking and payment untouched. For a traveller's request, only with the Buddy's agreement |
| Prices one after another | each change is measured from the price in force: the last one applied or accepted, the reviewed total before any. 40 to 30 to 25 gives 10 and 5. Up again from 30 to 35 waits for the traveller |
| A lower price from the platform | needs the Buddy's agreement as well, and stores it. Whether the platform may lower a Buddy's price alone is not decided |
| Expiry found late | the cancellation is timed at the deadline, when the window ran out, not when the sweep found it |
| An ordinary booking, which stores a local date and time and no instant | the window is capped by the start the caller gives, which must be possible for that date and time, or else by the earliest instant it can be anywhere |
| A change to answer, at or after the start | not opened (`booking_not_changeable`, `start_reached`) |
| Higher price | recorded as accepted only on the traveller's answer; the additional amount is in the basis; nothing is collected |
| Any step sent again, or twice at once | one record, one cancellation |
| A decided record | cannot be changed or deleted; readable by the service role only |

The refund reason in the basis follows who was answerable: `provider_cancelled` for the Buddy,
`service_unavailable` for the platform, as Finance proposed. A lower price has the reason
`price_decreased`.

The prices and both differences are the price of the service, the booking's reviewed total. No tip,
no tax and no payer fee are in them. `change_id` is one row per change and can key one refund.

The view also gives, for each decided change: `seq` (rises with every record and orders a booking's
decisions), `kind` (`cancelled`, `price_reduced`, `price_increased`, empty where no price changed and
nothing was cancelled, and for a record that waits for a person), `decided_by` (the traveller who
answered), `agreed_by` (the Buddy's user who agreed, where that was required) and `delivery`
(`not_started`, `started` or `unknown` at the decision, as far as the booking side can tell).

The prices are what was agreed, and they are absolute. The booking side does not know whether an
agreed higher price was paid, or what was captured at all. What is owed back or still to pay has to be
worked out by the payment owners from these prices and from what was captured, not copied from the
differences: a lower price agreed before anything was paid is no refund, and a lower price after an
unpaid higher one is none either.

## 3. Findings

1. **The booking's status cannot say who caused the cancellation.** The installed guard accepts
   `cancelled_by_buddy` only on the Buddy's own recorded release. The draft does not stand in for
   one, so every declined or expired change ends as `cancelled_by_traveler`, with the cause and the
   answerable party in the record. The installed refund code reads the status. Until it reads the
   cause, these cancellations are handled as an ordinary traveller cancellation: money paid earlier
   is not returned by itself, and a trust event is recorded against the traveller. This is the main
   dependency on Chat 01 and Chat 02.
2. **After the start.** The draft cancels a booking only while it is confirmed or scheduled. The
   deadline is capped by the start, but nothing stops a booking from starting with the window open.
   A window that is declined or runs out then cancels nothing and is recorded as `needs_review` with
   basis `review`: the owner's rule for it (a full eligible refund, the Buddy paid for what was
   delivered, the platform bearing that part) needs the delivered portion, which is Finance's. A
   change imposed after the start is refused here (`booking_not_changeable`). Nothing shows a
   `needs_review` record to a person yet.
3. **A higher price cannot be collected today.** Checkout refuses a new payment for a booking that has
   been paid, and so does the proposed open-attempt rule on the payment draft branch. The payment
   owners have to say how an accepted additional amount is collected.
4. **A lower price needs a partial refund or a reduced authorization.** Neither exists as a path for a
   price change today (Finance's answer R3). Finance names a conflict with the reviewed settlement in
   its private review.
5. **Nobody is told.** Opening a window writes no notice. The owner made the missing notice a release
   blocker for the co-host rule so that a party has a meaningful chance to answer; the same holds here.
6. **The length of the window is not chosen.** It is a parameter of the opening call. Somebody has to
   set it for Buddy bookings.
7. **The installed change requests are not connected.** `buddy_booking_change_requests` gives every
   request its own 24 hours, and `layover_buddy_accept_change` applies an accepted date, time or
   shorter duration in place. The draft touches neither. How a request there becomes a recorded change
   here, and whether a shorter duration is a lower price, is for the Buddy owner.
8. **The price of the booking is not changed.** A reviewed offer cannot change in place. The draft
   records the accepted price; how it reaches the booking is the Buddy owner's.

9. **A booking ended by somebody else while an imposed change is open.** The owner decided the
   traveller's own cancellation: it is a decline, with a full refund. A cancellation by the Buddy, by
   support or by an older route while a window is open is not decided. The window then ends as
   `needs_review`. The installed rule already returns the money by itself when the Buddy cancels, so
   Finance should not hold that case because of the record.
10. **The price in force is kept here, not on the booking.** A booking whose reviewed total is changed
    by another route would no longer agree with these records. Whoever applies an accepted price to
    the booking has to keep the two in step.

11. **Checkout still charges the booking's own price.** A lower price agreed before payment is in these
    records and not on the booking. Until an agreed price reaches the booking, or checkout reads the
    price in force, a first charge at the replaced price has to be refused. The payment owner does that.
12. **An expiry at the start.** Where the deadline is the start, a cancellation timed at the deadline
    is not before the start, and the installed refund rule then sends the refund to support. The
    refund rule has to read the cause (finding 1).
13. **A paired Roam and Buddy booking.** Nothing here is written when the Roam side of a pair ends
    because of a change. Whatever cancels the Buddy booking then has to record it in the same way.

Added with the price rules of decision 6:

14. **A lower price that is still above the paid one.** 40 paid, 50 accepted and not paid, lowered
    to 45: the traveller owes 5 and never answered the 45. The record names the acceptance of 50 as
    the consent that covers it (`consent_change_id`, `consent_minor`). That is consent to a price.
    Whether it is enough to charge, or the traveller has to authorise the 5 again, is the capture
    owner's rule: the owner's text says the reduction itself cannot authorise a charge.
15. **The start time with a payment still open.** The draft refuses the start and does nothing else.
    It does not cancel the booking and does not fall back to the paid price. What should happen then
    is not decided. A Buddy can lower the price back to the paid one, and Finance then confirms.
16. **Finance's confirmation holds the start.** After 40 paid, 50 not paid, back to 40, the status is
    `awaiting_finance` and the service cannot start until Finance reports `not_required`. That report
    has to come without a person, or bookings wait.
17. **The reports are the payment owners' to send.** If the capture owner never reports `paid`, the
    price stays `pending` and the start stays refused. Who calls what, and when, is in the contract
    the three chats still have to agree.
18. **The first price is taken as the price to measure from.** The record does not know whether it
    was paid. Finance works that out; a reduction below it is recorded as `refund_due` either way.
19. **A decline needs no step.** A traveller who declines refuses the change whatever it has become.
    Only an acceptance is tied to the terms that were seen.
20. **A no-show is not a start** and is not refused by the start rule.
21. **Two triggers on an installed table.** Both are on `rent_buddy_bookings`. The start rule is the
    first object of the draft that can refuse an installed action.

## 4. Expected outcomes for the payment owners

Synthetic figures: a booking of 40.00, paid. Not tested here; these are the outcomes the owner's
decisions ask of the payment code, for Chat 01 and Chat 02 to implement and test.

| Case | Booking side (this draft) | Money (payment owners) |
| --- | --- | --- |
| Buddy raises to 50.00, traveller declines | cancelled, `material_change_declined`, `full`, `provider_cancelled` | 40.00 back to the original method, by itself, no trust event |
| Platform moves the service, no answer by the deadline | cancelled, `reconfirmation_expired`, `full`, `service_unavailable` | 40.00 back, by itself |
| The same, payment only authorized | as above | the authorization is voided |
| The same, outcome of the payment unknown | as above | reconcile first; no further step until known |
| Refund fails or its answer is lost | unchanged; the record is fixed | the refund stays recorded and is retried against the same change |
| Traveller's own request, declined | `restored`, `original_policy` | nothing |
| Traveller then cancels | installed cancellation, no cause | the original policy |
| Price falls to 30.00 | `applied`, `difference`, decrease 10.00 | 10.00 back; booking and the rest of the payment stay |
| Price rises to 50.00, accepted | `accepted`, `none`, increase 10.00 | 10.00 collected only now; how is open (finding 3) |
| Price falls to 30.00, then to 25.00 | two records, decreases 10.00 and 5.00 | 15.00 back in all, one refund per record |
| Declined or run out after the service started | `needs_review`, `review`, cause kept | a person: traveller's full eligible refund; the Buddy keeps the pay for what was delivered; the platform bears it |
| Traveller cancelled the usual way with an imposed change open | `declined`, `material_change_declined`, `full`, at once | 40.00 back, by itself, as for a decline |
| Booking ended by support or the Buddy with an imposed change open | `needs_review`, `review` | not decided (finding 9) |
| A second payer's charge is under way or done | not in this draft | reconciliation; no automatic refund |

Prices that follow an increase that was not paid (40.00 paid, 50.00 accepted and not paid):

| Next price | Recorded | For the payment owners |
| --- | --- | --- |
| 55.00, accepted | latest accepted 55.00, `pending`, measured from 40.00; the 50.00 is `superseded` | 15.00 is the difference of the agreed prices; Finance says what is outstanding |
| 45.00, applied | latest accepted 45.00, `pending`, measured from 40.00; consent: the acceptance of 50.00 | 5.00 is the difference; no refund |
| 40.00, applied | latest accepted 40.00, `awaiting_finance` | nothing more is asked once Finance reports `not_required` |
| 35.00, applied | latest accepted 35.00, `refund_due`, basis `difference` | 5.00 is the difference to give back, not 15.00 |

## 5. Rollback

The rollback drops everything, the start rule included, while no change is recorded. Once one is, it refuses and changes
nothing: a decided record is what a refund is worked out from, and an open one holds a deadline. To
take the functions out of use then, revoke their EXECUTE from the service role. It restores no booking.
It is its own transaction, so the refusal also stops everything when the file is fed to plain `psql`
(tested), and it waits at most ten seconds for its locks; after a timeout or deadlock, run it again.

## 6. Verification

Local PostgreSQL 17.11 with PostGIS, disposable cluster, one cloned database: 38 of 38 pass, twice.
The suite installs the draft, rolls it back empty, installs it again, and ends with the refused
rollback. Concurrency: two declines at once; an acceptance served after the deadline beside the
sweep; a decline and a payment completing together, in both orders; a decline and an ordinary
cancellation at once; two changes arriving at once; an acceptance and a start at once.

PostgreSQL 16, hosted CI: the first version (14 tests) passed in run 51056066191 at `ecdd54eeb`, in
database shard 4 of 4. All four database shards of that run passed with nothing skipped. The run's
verdict is a failure because of two jobs this branch does not touch (the api-server unit suite and
the standalone checks), as in the earlier runs. The 38-test version has not run there yet.

## 7. Not done

- No payment, refund or Finance code, no test of a refund, and no amount outstanding worked out.
- No notice, no client, no connection to the installed change requests.
- Changes after the start of the service.
- Paired Roam and Buddy bookings and Trail fares.
- Roam: a Roam outing has no price and no payment; its reconfirmation is in `migration-draft-20261222.md`.

## 8. Changes after the Finance review

Finance read the first version and found faults that are corrected here:

| Fault | Correction |
| --- | --- |
| A window that ran out after the booking had started, or after it was cancelled another way, was stored as a full-refund basis although nothing was cancelled | a full basis only where this record's closing cancelled the booking, enforced by the table; otherwise `needs_review` |
| Every change was measured from the first price, so two decreases were counted twice over and a rise after a decrease passed as a decrease | the price in force |
| A traveller could lower the price alone | the Buddy's agreement is required and stored for every change the traveller asked for |
| A lower price had no stored reason | `price_decreased` |
| It was not said what the differences contain | the service price only |

After the capture owner's review:

| Fault | Correction |
| --- | --- |
| An expiry at the start was timed by the sweep, after the start, and so got no refund from the installed rule | timed at the deadline; at the start itself the refund rule must read the cause |
| The cap used the appointment's instant only, so a window on an ordinary booking ran past its start | capped by the given or the earliest possible start |
| An acceptance was stored for a booking that had ended | refused (already corrected above) |
| The platform could lower a price alone | needs the Buddy's agreement until the owner decides |

After the owner's decision on an ordinary cancellation: the draft adds a trigger to
`rent_buddy_bookings` that ends the open window when the traveller cancels. Before, such a window
waited for its deadline and then went to a person.

After the owner's decision to keep the agreed price apart from its payment: the payment history, the
report function, the start rule, the price-state view and the step an acceptance names were added.
The two differences in the view are now measured from the last price with no open payment. Before,
they were measured from the latest agreed price, so a reduction after an unpaid increase read as
money to give back.
