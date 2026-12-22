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

Requirements: no duplicate refund, capture or release; the original price, the revised price, who
initiated the change and the refund reason are kept; a failed refund stays recorded for retry and
reconciliation; repeated changes never extend a reconfirmation deadline; concurrent expiry, decline,
payment completion and refund retries are tested.

## 2. What the draft is

`artifacts/api-server/src/test/db/fixtures/bookingMaterialChangeProposal.sql`, with its rollback
`bookingMaterialChangeRollbackProposal.sql` and `bookingMaterialChangePolicy.db.test.ts` (14 tests).

| Object | What it holds or does |
| --- | --- |
| `rab_material_changes` | one window per booking at a time: who is answerable (Buddy, platform, traveller), original and revised price, one deadline, the outcome, the cause, the refund basis and reason |
| `rab_material_change_steps` | every change made in a window, in order, each under a key stored once |
| `rab_material_change_open` | records a change. Opens a window, or adds to the open one without moving its deadline, or records a lower price at once |
| `rab_material_change_answer` | the traveller accepts or declines. At or after the deadline the answer is too late |
| `rab_material_change_expire_due` | the sweep: closes every window that has run out |
| `rab_material_change_refund_basis` | what the payment owners read: outcome, cause, who was answerable, `full` / `difference` / `original_policy` / `none`, the two price differences |

Rules, each tested:

| Rule | Outcome recorded |
| --- | --- |
| Imposed change, declined in time | booking cancelled once with cause `material_change_declined`; basis `full` |
| Imposed change, not answered by the deadline | the sweep cancels with cause `reconfirmation_expired`; basis `full`; nobody has to ask |
| Answer at or after the deadline | too late; the same expiry |
| Traveller's own request, declined or run out | `restored`; the booking is untouched; basis `original_policy` |
| Imposed change while the traveller's request is open | the window becomes an imposed one, on the same deadline. A later request of the traveller's does not take it back |
| Further changes in an open window | the deadline never moves later, whoever makes them and whatever window they ask for. A direct write that moves it later is refused |
| Lower price, nothing else changed | recorded at once as `applied`; basis `difference`; no deadline; booking and payment untouched |
| Higher price | recorded as accepted only on the traveller's answer; the additional amount is in the basis; nothing is collected |
| Any step sent again, or twice at once | one record, one cancellation |
| A decided record | cannot be changed or deleted; readable by the service role only |

The refund reason in the basis follows who was answerable: `provider_cancelled` for the Buddy,
`service_unavailable` for the platform, as Finance proposed.

## 3. Findings

1. **The booking's status cannot say who caused the cancellation.** The installed guard accepts
   `cancelled_by_buddy` only on the Buddy's own recorded release. The draft does not stand in for
   one, so every declined or expired change ends as `cancelled_by_traveler`, with the cause and the
   answerable party in the record. The installed refund code reads the status. Until it reads the
   cause, these cancellations are handled as an ordinary traveller cancellation: money paid earlier
   is not returned by itself, and a trust event is recorded against the traveller. This is the main
   dependency on Chat 01 and Chat 02.
2. **After the start.** The draft cancels a booking that is confirmed or scheduled. The deadline is
   capped by the start, so a window cannot stay open into the service. A change imposed after the
   service has started is refused here (`booking_not_changeable`). The owner's rule covers that case
   (decision 3). It needs the delivered portion, which is Finance's, so it is not drafted.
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
| Declined after 10.00 of service was delivered | not drafted (finding 2) | traveller 40.00 back; the Buddy keeps the pay for the 10.00; the platform bears it |
| A second payer's charge is under way or done | not in this draft | reconciliation; no automatic refund |

## 5. Rollback

The rollback drops everything while no change is recorded. Once one is, it refuses and changes
nothing: a decided record is what a refund is worked out from, and an open one holds a deadline. To
take the functions out of use then, revoke their EXECUTE from the service role. It restores no booking.

## 6. Verification

Local PostgreSQL 17.11 with PostGIS, disposable cluster, one cloned database: 14 of 14 pass. The suite
installs the draft, rolls it back empty, installs it again, and ends with the refused rollback.
Concurrency: two declines at once; an acceptance served after the deadline beside the sweep; a
decline and a payment completing together, in both orders. PostgreSQL 16: not run yet. The hosted run for this
draft starts when it is pushed.

## 7. Not done

- No payment, refund or Finance code, and no test of a refund.
- No notice, no client, no connection to the installed change requests.
- Changes after the start of the service.
- Paired Roam and Buddy bookings and Trail fares.
- Roam: a Roam outing has no price and no payment; its reconfirmation is in `migration-draft-20261222.md`.
