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
`bookingMaterialChangeRollbackProposal.sql` and `bookingMaterialChangePolicy.db.test.ts` (59 tests, all
expected to pass; no test in it is an expected failure). A second, small file is installed after
Finance's own change: `bookingMaterialChangeFinanceLinkProposal.sql`, with its own rollback.

The agreed prices are the booking side's. What is outstanding is Finance's answer, and taking the
money is the capture owner's. So the draft stores no payment status and works out no amount: it
reads `rab_finance_obligation(booking)`, which Finance provides. In the tests a stand-in returns what
a test wrote down, so they show how the booking side reads an answer, not that Finance's real
answers fit.

Revised after Finance read the first version (section 8).

| Object | What it holds or does |
| --- | --- |
| `rab_material_changes` | one window per booking at a time: whose window it is (Buddy, platform, traveller), original and revised price, one deadline, the outcome, the cause, the refund basis and reason |
| `rab_material_change_steps` | every change made in a window, in order, each under a key stored once |
| `rab_material_change_open` | records a change. Opens a window, or adds to the open one without moving its deadline, or records a lower price at once |
| `rab_material_change_answer` | the traveller accepts or declines. The answer names the change it answers, for an acceptance and for a decline. If that change is decided already, its stored outcome is returned and whatever window is open now is left alone. At or after the deadline the answer is too late. An acceptance also names the step the traveller saw; if the terms moved since, it is refused (`terms_changed`) |
| `rab_material_change_expire_due(limit)` | the sweep: closes every window that has run out, and every decline that could not cancel yet, at most `limit` a pass (200 unless told), and returns how many. It never waits for a booking that somebody else holds; that one is left for the next pass. A cancellation that another installed rule refuses leaves that window open, with the refusal noted on the record (`cancellation_refused`), and does not stop the others |
| `rab_material_change_cancellation_check(booking, change, seen step, showed review)` | for the cancellation route to ask before it cancels: does a cancellation still mean what the traveller's screen said? Empty for yes. `terms_changed` when what the screen showed and what a cancellation gives now differ, or the named window has ended and nothing is kept from it. `review_required` when a person decides now (the span of an estimated start, finding 41) and the screen did not say so: the route shows that, and the next try, sent with `showed review`, goes through and is stored for a person. An open imposed change is judged first: it gives a full basis whatever an earlier window keeps. With no change named the answer is empty, except `review_required` in that span. It judges the booking, so a screen that shows a kept refund names the window it is kept from. It reads only. The route has to call it in one transaction with the cancellation |
| `rab_material_change_kept_basis(booking, at)` | for the routes and their screens: is a full refund kept for this booking (finding 41), from which window, since which step, until when (`until`, and `until_latest` where the start is only known as a span), and whether the start is `known` or `estimated`. `basis` is `full`, or `review` inside that span. Empty when nothing is kept. It reads only |
| trigger `zz_rab_material_change_on_cancel` on `rent_buddy_bookings` | ends the open window when the traveller cancels the ordinary way. It writes these records only; it never changes the booking or refuses the cancellation. The one object the draft adds to an installed table |
| the same trigger, for a cancellation by anybody else | taken up only when the imposed window had already run out: the record is then `expired` with a full basis, and says who ended the booking in `booking_status_after`. Before the deadline such a cancellation is left as it was (finding 9) |
| trigger `zz_rab_material_change_no_show_gate` on `rent_buddy_bookings` | refuses a no-show report (`booking_no_show_blocked`) while an imposed change is open or has run out and is not cancelled yet, and while a full refund is kept (finding 41). A request of the traveller's own does not stop a report otherwise. Where the start is only known as a span, it does not refuse inside the span |
| trigger `zz_rab_material_change_no_show_report_gate` on `rent_buddy_safety_events` | refuses the no-show report itself in the same state, before it is stored. The routes store the report first and move the booking second, so a refusal at the booking alone would leave a report against the other party on every try. A safety check-in is never refused. It writes nothing onto the report |
| `rab_material_change_no_show_notes` | one record for a no-show that was let through inside the span of an estimated start (finding 41): the booking, the window the full refund was kept from, and what was kept at that moment. Written by the no-show rule on the booking when it moves to `no_show_pending`, so whichever route moves it. Fixed once written. Read by the service role only, for the dispute and alert screens; never shown to the party who reported |
| trigger `zz_rab_material_change_terms_gate` on `rent_buddy_bookings` | refuses a change of date, time, length or service by another way while a change is open (`booking_terms_change_blocked`) |
| trigger `zz_rab_material_change_start_gate` on `rent_buddy_bookings` | refuses the start of a service while a change waits for its answer and, once the Finance link is installed, while Finance reports a payment as outstanding. A booking without a record is never refused. The second object the draft adds to an installed table |
| `rab_material_change_start_block` | says why a service cannot start, or nothing |
| trigger `zz_rab_material_change_price_gate` on `rent_buddy_bookings` | refuses a change of `total_usd` or `reviewed_total_minor` written in place onto a confirmed, scheduled or begun booking that has a reviewed total (`booking_price_change_unrecorded`). A booking from the quote path is fixed by the installed rule already; this covers the one that is not. A booking not yet agreed, and one without a reviewed total, are not touched |
| `rab_material_change_price_in_force` | the agreed price in force for a booking: the last one applied or accepted here, and before any the booking's own total (`total_usd`, in minor units) where it has a reviewed total. Not the reviewed total itself: until the Buddy accepts, the price can still move, and only the booking's total moves with it. What a first payment has to be compared with. Says nothing about what was paid |
| trigger `zz_rab_material_change_addon_gate` on `rent_buddy_booking_addons` | refuses a priced add-on on the bookings the price rule covers, before it is stored (`booking_price_change_unrecorded`). An add-on without a price is not touched |
| `rab_material_change_refund_basis` | what the payment owners read, one row per decided change: outcome, cause, whose window it was (`initiator`; for a cancelled booking the answerable party is in `refund_reason`, not there), `full` / `difference` / `original_policy` / `none`, the price agreed before and the two differences from it, who answered and who agreed. Added: `price_role` (`latest_price` or `superseded`, for a decision that changed the price), `replaced_by`, the price first agreed, the caller's reference, and `price_set_by`: who made the step that set the window's final price. `agreed_by` is the Buddy's user who agreed to that price, at that step or a later one at the same price. The differences are of agreed prices: an agreed higher price may not have been paid |
| `rab_material_change_price_state` | one row per booking: the price first agreed, the price agreed last and the decision that set it, a proposed price with its step and deadline, and how many price decisions were superseded. Nothing in it says what was paid |
| Finance link: `rab_material_change_payment_state` | for each price decision a payment status derived from Finance's answer: `superseded`, `cancelled`, `pending`, `refund_due`, `settled`, or `unknown` when Finance has no answer, holds it, or answered for another decision. Finance's figure is repeated as it came |

Rules, each tested:

| Rule | Outcome recorded |
| --- | --- |
| Imposed change, declined in time | booking cancelled once with cause `material_change_declined`; basis `full` |
| Imposed change, not answered by the deadline | the sweep cancels with cause `reconfirmation_expired`; basis `full`; nobody has to ask |
| Answer at or after the deadline | too late; the same expiry |
| Traveller's own request, declined or run out | `restored`; the booking is untouched; basis `original_policy` |
| Imposed change while the traveller's request is open | the window becomes an imposed one, on the same deadline. A later request of the traveller's does not take it back |
| Further changes in an open window | the deadline never moves later, whoever makes them and whatever window they ask for. A direct write that moves it later is refused |
| A new price decision | it supersedes the one before it, by the order of the decisions; no decided row is changed. An accepted change of other terms at the same price is not a price decision and supersedes nothing |
| Payment status of the last price decision | read from Finance's answer, never stored. An answer about a replaced price is not taken for the last one |
| The booking is cancelled, by anybody | the status is `cancelled`, whatever Finance's last answer said |
| A payment that goes through after its price was replaced | changes nothing in these records |
| An acceptance of terms that have moved since | refused; the window stays open with its deadline |
| An answer sent again after another window opened | it is the old answer to the change it names. The new window is not accepted and not declined by it |
| A lower price, or the price in force again, set in a window that held nothing but a price | the window ends at once: `applied` with the difference, or `restored` with nothing to give back. Silence can then cancel nothing |
| A lower price alone, added to a request of the traveller's own | it does not take the request over. Left unanswered, the request restores the booking |
| A window that ran out, and its cancellation is refused by another rule | the window stays open and is tried again. When the booking is then ended by anybody, the record is `expired` with a full basis |
| A no-show reported while an imposed change is open or ran out | refused, and no report is stored |
| The Buddy answers the traveller's own request with a price up to the one the traveller asked for last | the request stays the traveller's. Left unanswered it restores the booking |
| The Buddy goes above the traveller's price and comes back to it, with nothing else changed | the window is handed back to the traveller. Left unanswered it restores the booking |
| The traveller cancels the ordinary way while a window is open that was imposed for a while and has been handed back | the traveller keeps the full refund (owner, 2026-12-22): outcome `declined`, basis `full`, cause `material_change_declined`. The record's initiator is `traveller`, and its reason names the party that had imposed, not the one that took the terms back |
| The same, after that window has run out or has ended another way, before the service starts | the full refund is kept (owner, 2026-12-22; finding 41): `declined`, basis `full`. Past its deadline the open window itself ends so; after it has ended, the cancellation gets a record of its own with `kept_from` |
| A traveller's step in an imposed window, and the window is later handed back | that step is not the price the traveller asked for. The asked price is stored with the window and moves only with a traveller's step in a window that was theirs |
| A price above the amount its payer attested, on a booking a coordinator confirmed | refused when it is recorded (`fresh_payer_approval_required`), and again at the acceptance. Nothing is stored, the price in force stays, the start is not blocked. A lower price and a change of other terms are taken |
| Any other price, lower or higher, on a booking that is a stop of a Trail | refused when it is recorded (`trail_booking_price_changed`) |
| The platform names the Buddy's agreement on a step that did not need it | checked and stored; the platform cannot go below that price alone afterwards |
| The traveller's own step repeats a price that was imposed | the window stays imposed. Imposed terms are taken by an answer |
| The platform sets a price below one the Buddy set or agreed to in the open window, without the Buddy | refused, also when it is above the price in force |
| A decline sent from a screen that was loaded before the window changed hands | refused; nothing is cancelled and nothing restored until the traveller has seen what the window has become |
| A decline that another rule refuses | kept on the record. The window ends as declined with a full basis when the booking is cancelled, by the sweep or by anybody, before or after the deadline |
| The date or time is moved by the older change route while a change is open | refused; the request there stays pending |
| A request of the traveller's own has run out and the sweep has not come | the service can start |
| Start of the service with a change open | refused (`booking_start_blocked`) |
| Start of the service after an accepted higher price | refused while Finance says something is outstanding, holds its answer, has none, or answered for another decision. A booking whose price was only lowered is not asked about |
| The traveller cancels the ordinary way while an imposed change is open | the window ends in the cancellation's own transaction as `declined`, cause `material_change_declined`, basis `full`; nobody waits for the deadline. If the window had already run out, it is the expiry it already was |
| The traveller cancels while their own request is open | the window ends as `restored`; the original policy applies |
| Terms were imposed on the traveller's own request and taken back, and the traveller cancels before the service starts | a full basis, cause `material_change_declined`, the reason naming the party that had imposed. If that window is still open, it ends as `declined`. If it has ended (the Buddy went back to the price in force, the traveller dropped the request, it ran out), the cancellation gets a record of its own that names the window in `kept_from`; a decided window is not written over |
| The same, on an ordinary booking whose start nobody gave, between the earliest and the latest instant its date and time can be | a person decides: `needs_review`, basis `review`, delivery `unknown`, with `kept_from`. The route check answers `review_required` until the screen has said so |
| The same, from the start of the service on, or after the traveller accepted terms later | the original policy; nothing is written for it |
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
answered), `agreed_by` (the Buddy's user who agreed, where that was required or named) and `delivery`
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
   **The price part is now refused.** The older route (`change-request` with `price_usd`, then
   `respond-change-request`) writes the new total onto the booking once the other party accepts. On a
   booking from the quote path the installed rule refuses that. On a booking with a reviewed total and
   no quote version it went through: the total changed, no change was recorded, and nothing was given
   back. The draft now refuses that write. Until the route records a change through
   `rab_material_change_open` instead, a price cannot be changed by it on such a booking. Its other
   fields (date, time, duration, service) are still not connected.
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
    The independent tests showed the other half: the new total is refused as well, because checkout
    compares it with the booking's own price, so such a booking cannot be paid at all. The draft now
    gives the price to compare with, `rab_material_change_price_in_force(booking)`. Reading it in
    checkout is the payment owner's change and is not made.
12. **An expiry at the start.** Where the deadline is the start, a cancellation timed at the deadline
    is not before the start, and the installed refund rule then sends the refund to support. The
    refund rule has to read the cause (finding 1).
13. **A paired Roam and Buddy booking.** Nothing here is written when the Roam side of a pair ends
    because of a change. Whatever cancels the Buddy booking then has to record it in the same way.

Added with the price rules of decision 6:

14. **Authorising the charge is the capture owner's.** 40 paid, 50 accepted and not paid, lowered
    to 45: the traveller owes 5 and never answered the 45. The payment chats settled that the 5
    belongs to the last decision, the 45, and is charged only with the traveller's own authorisation
    of that amount. The booking side records the reduction and gives no authorisation.
15. **The start time with a payment still open.** The draft refuses the start and does nothing else.
    It does not cancel the booking and does not fall back to the paid price. What should happen then
    is not decided.
16. **The start waits for Finance.** After an accepted higher price a service cannot start until
    Finance has answered for the last price decision. If Finance's answer comes late or is held, the
    start is held with it. Finance's function and its timing are not built yet.
17. **The link depends on Finance, and on the capture rule.** It also needs
    `rab_attempt_may_still_be_taken` from the capture proposal, and holds a start after an accepted
    higher price while a payment of the booking can still be captured, whatever Finance says is owed.
    So it is installed after both. In this suite both are stand-ins.
    It installs only where `rab_finance_obligation(uuid)` exists and
    reads the keys `change`, `service_minor`, `refund_minor` and `held`. It does not check which
    captures an answer counted; the capture owner checks that before a charge.
18. **A difference is not a refund.** `refund_scope` `difference` and `decrease_minor` describe agreed
    prices. After an increase that was not paid, a lower price may give nothing back, or still leave
    something to pay. Finance counts from the price that was paid for.
19. **A decline needs no step, with one exception.** A traveller who declines refuses the change
    whatever it has become. Only an acceptance is tied to the terms that were seen. The exception is
    a window that has changed hands between the traveller's own request and imposed terms. Declining
    one's own request restores the booking; declining imposed terms cancels it. A decline from before
    the window changed hands meant the other of the two, so it is refused (`terms_changed`) until it
    names a step at or after the change of hands.
20. **A no-show is not a start** and is not refused by the start rule.
21. **Seven triggers on installed tables.** Five are on `rent_buddy_bookings`, one on
    `rent_buddy_booking_addons`, one on `rent_buddy_safety_events`. All but the cancel trigger can
    refuse an installed action. The routes they refuse answer their general failure today.
22. **Two stand-ins for Finance.** This suite and the capture owner's each bring a test stand-in for
    `rab_finance_obligation`. When the drafts are combined, one should remain.

23. **Add-ons are refused with it.** The add-on route also raises `total_usd` in place. On an agreed
    booking with a reviewed total the price rule refuses that too: it is a higher price with no
    record, so nothing more would be asked for. The route stores the add-on before it raises the
    total, so the add-on would have stayed attached, in no total. A priced add-on is therefore refused
    before it is stored. That also holds for a booking from the quote path, where the add-on was
    stored until now although its total could never be raised. Whether add-ons on an agreed booking
    should become a recorded change is not decided. The route still answers its general failure.
24. **Such bookings exist.** The independent review traced it: the app sends a reviewed total with
    every request and the quote terms only when a start time is set, and the start time is optional.
    The tests here still make one by hand.
25. **A refusal reaches the person as a general failure.** No route is changed by this draft. A start
    refused by the start rule and a price refused by the price rule arrive as a database error, and
    the routes answer with their general failure. The route has to answer with the reason: the start
    rule raises `booking_start_blocked` with the reason as its detail (`reconfirmation_open`,
    `finance_answer_required`, `payment_unresolved`), and `rab_material_change_start_block(booking)`
    gives the same reason before the write. That is a route change for the integration.

26. **A reported delay can hold back the full refund.** The installed delay rule refuses every end of
    a booking but a dispute while a delay case waits. A window that ran out on such a booking cannot
    cancel it. The draft then leaves the window open and tries again, and stores the full basis when
    the delay case ends, however it ends. Until then the traveller waits, at most until the case's
    cutoff. The Buddy who imposed the change can cause that by reporting a delay at the start. The
    draft does not refuse the delay report: that rule is not this draft's. Whoever owns it should
    decide whether a delay can be reported for a booking whose change has run out.
27. **Refusing the no-show is this draft's reading.** The owner decided that an expired imposed change
    cancels with a full refund, and that a service cannot start while an answer is open. A no-show
    report in that state would turn the cancellation into a dispute against the traveller. The draft
    refuses it. The owner has not said so in these words.
28. **A lower price alone does not take over the traveller's request: also a reading.** The owner
    decided that a lower price never puts the booking at risk. Taking the request over would make
    silence cancel the booking. Whether the Buddy's discount should instead end the traveller's
    request is not decided.
29. **`restored` has a second use.** It was the outcome of a traveller's own request that was declined
    or ran out. It is now also the outcome of an imposed proposal that was taken back to the price in
    force with nothing else changed. The initiator tells the two apart. Both mean: the original
    booking stands, on its original policy.
30. **An `expired` record can follow somebody else's cancellation.** `booking_status_after` is then
    `cancelled` or `cancelled_by_buddy`, not the traveller's status. The basis is full all the same.

31. **A `declined` record can follow somebody else's cancellation too.** When the traveller declined
    and another rule refused the cancellation, the decline is kept. `booking_status_after` is then
    whatever ended the booking. `decided_by` is the traveller who declined.
32. **One of the two no-show routes still leaves a row.** The older route stores a safety check-in
    before it moves the booking. That check-in names no other party and is not counted against
    anybody, and this draft never refuses a safety check-in. The route should check first all the same.
33. **The add-on route can still be split by the acceptance.** It stores the add-on and raises the
    total in two requests. If the Buddy accepts between the two, the add-on is stored and the total is
    refused. That needs the two writes in one database function, which is a change to the route.
34. **Length and service are held with the date.** The review asked for the date and time. A change
    of the length or the service by another way while a change is open is refused as well: the
    traveller would answer terms that moved without a step.
35. **A change of date by the older route is not a recorded change.** After the window is answered
    the older route can move the date of an agreed booking again, without a record here. Whether that
    route should go through these records is not decided.

36. **What "other terms" is measured against.** `p_other_terms` says whether that step changes
    anything but the price, against the terms as they stood before the step, not against the booking.
    A step that repeats or only moves the price sends false. A caller who sends true for a repeat
    records other terms that are not there, and somebody else's such step takes a traveller's request
    over. The function cannot check this; the caller has to get it right.
37. **Other terms added by somebody else are never handed back.** A window is handed back to the
    traveller only when the price comes back to what the traveller asked for and no step of somebody
    else changed other terms. The records have no way to say that other terms were withdrawn.
38. **The length of an agreed booking can be changed by one party alone, by an installed route.** The
    add-time route was there before this draft. This draft only refuses it while a change is open.
    Whether added time should be a recorded change, answered by the other party, is not decided.
39. **Taking the feature out of use leaves its refusals on.** With the recording of new changes
    revoked, a price still cannot be written onto an agreed booking in place and a priced add-on is
    still refused, and there is then no way to record a price at all (tested). Lifting the refusals
    means dropping the price rule and the add-on rule, which reopens the hole they close: the agreed
    price in these records could then differ from the booking again. That is a decision for whoever
    takes it out of use, not a step this draft recommends.

40. **A cancellation from an out-of-date screen.** Decided by the owner on 2026-12-22: a traveller
    keeps the full refund when imposed terms are taken back, until the service starts (point 41).
    From the step at which terms were first imposed, the traveller's ordinary cancellation declines
    what was imposed, with a full basis, whichever screen it came from. A hand-back, the deadline
    and the end of the window change nothing before the start. Cases are left that need the
    cancellation route: a screen from before anything was imposed, which showed a cancellation on
    the original policy; a screen that showed the full basis when the start has been reached or the
    traveller has accepted terms since; and imposed terms that were not imposed on a request of the
    traveller's and were withdrawn, where nothing is kept. For those the route has to send the
    change and the step its screen showed and ask `rab_material_change_cancellation_check` before it
    cancels, in one transaction with the cancellation. That is a change to the route and is not made
    here. For its screen the route can ask `rab_material_change_kept_basis` whether a full refund is
    kept for a booking, from which window, and until when.
41. **How long the full refund is kept.** Decided by the owner on 2026-12-22: until the service
    starts. So it outlasts the window. The two cases that were open are both kept now: the traveller
    asks for 60, the Buddy sets 65 and then goes back to 40, the price in force (the Buddy alone no
    longer ends the traveller's full refund); and after a hand-back the traveller declines and does
    not cancel. Two conditions of it were put to the owner, who decided on 2026-12-22 to keep both
    as built: accepting terms later ends it, and only terms imposed on the traveller's own request
    are kept. The other points below are the draft's own reading:
    - **The start** is read from the booking as it is at the cancellation. A booking with an instant
      of its own has that one. An ordinary booking has a local date and time and no zone. The start
      a caller gave is used only while the booking still has the date and time it was given for. It
      can come with any record of the booking, newest first, and with a further step of a window
      that had only the estimate (once; another instant after that is refused,
      `start_already_given`). What a record was made from is stored with it (`start_given`,
      `made_from_date`, `made_from_time`); an older route can move the date after the window has
      ended. Otherwise
      only the earliest and the latest instant that date and time can be anywhere are known, 26
      hours apart, or 50 where the booking has no time of day: the basis is full before the
      earliest, goes to a person between the two
      (`needs_review`, delivery `unknown`), and is nothing from the latest on. The estimate the
      window stores for its deadline is never used as the start.
    - **Accepting terms later ends it** (owner, 2026-12-22). After the traveller accepts another
      change, however small, the terms are agreed and nothing imposed is left to decline.
    - **Only terms imposed on the traveller's own request** (owner, 2026-12-22). A change the Buddy
      or the platform imposed on their own and withdrew keeps nothing.
    - **A no-show cannot be reported while it is kept**, as before in a handed-back window. From the
      start on it can, as on any booking. Inside the span of an estimated start the rule here does
      not refuse, since the service may have begun; the no-show route has to check the real start.
    - **Taken back by the party that imposed.** If the traveller's own step, with the Buddy's
      agreement, ends the imposed terms (asked 60, the Buddy set 65, the traveller goes to 40),
      nothing is kept: nobody took imposed terms back.
    Two things this depends on outside the draft, both for the routes. The start route checks no
    time: a Buddy who presses Start days early moves the booking out of the states a traveller can
    cancel from, and with that ends the kept refund in practice. And the routes that open a change
    should pass the real start (`p_starts_at`), which they know from the place; without it every
    ordinary booking has the span above. The no-show routes' own check of the real start is a
    condition for installing this: inside the span the rule here lets a no-show through, and
    notes for the person who decides what was kept for the traveller at that moment
    (`rab_material_change_no_show_notes`; the dispute and alert screens have to show it).
    Conditions for the routes before this is installed, in one place: the start route refuses an
    early start while a full refund is kept; the cancel route calls the check in one transaction
    with the cancellation and passes the change and step its screen showed and whether it showed
    that a person decides; the routes that open a change pass the start; and that start is worked
    out from the place, never taken from the Buddy's own value.
    For Finance: the record written in the span has delivery `unknown` and waits for Finance's
    decision on what was delivered, as its contract says for `unknown`. Finance confirmed on
    2026-12-22 that its decision function takes that record, also with the answer "nothing", and
    then refunds in full; it ran its own suite against this draft. It sends nothing before a person
    has decided, so the route's text for `review_required` must not promise a full refund.
    Finance reads `refund_reason` as the imposing party on every declined, expired and
    needs_review record; the table requires it there.
    The record written at such a cancellation has no steps and no price change (both prices are the
    price in force); its initiator is the party that had imposed. Finance reads it as any other
    `declined` record with a full basis. The cancel route still decides whether a traveller can
    cancel at all at that moment; this draft only says on what basis.
42. **Coordinated bookings and Trail stops.** A booking a coordinator confirmed has a standing
    operation with the amount its payer attested (4218, 4232). The payment owners refuse to collect
    a price above it. Recorded and accepted all the same, such a price left the booking unable to
    start. The draft now refuses it when it is recorded. Not decided: whether the traveller's
    acceptance can stand for a new attestation by the payer. On a Trail (4283) a refund of a
    difference leaves the whole Trail unfunded, and going back to the old price does not repair it;
    the draft refuses every other price there until the Trail's owner decides what a changed price
    means. Both refusals read installed tables only and need nothing from the payment drafts.
    For the Trail's owner: a stop can be linked while a price change is open, or after one. The
    acceptance is then refused and the window stays. The way out is a step back to the price of
    the plan; without it an imposed change runs out and silence cancels the booking. Known limit:
    the link of a Trail that has ended still blocks every price change on its booking. The payment
    side has the same condition, so both have to change together.
43. **What the tests stand on.** Until this change every booking in the suite was confirmed through
    the coordinator, so every one of them was attested at 40.00. With the refusal above, none of
    their price increases would be taken. The suite's bookings are now confirmed by the traveller
    themselves (`rab_quote_action`, `confirm`), which leaves no standing operation; one test uses
    coordinated bookings and a Trail link on purpose, and one repeats the central cases on
    coordinated bookings at prices up to the attested amount (decline, deadline, cancellation in an
    imposed and in a handed-back window, the traveller's own request, the start, an accepted
    increase below the attested amount).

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

Prices that follow an increase that was not paid (40.00 paid, 50.00 accepted and not paid). The
last two columns are Finance's to answer; the tests write an answer down and the draft only repeats
it:

| Next price | Recorded by the booking side | Finance: outstanding | Status shown |
| --- | --- | --- | --- |
| 55.00, accepted | price agreed last 55.00; the 50.00 superseded | 15.00 | `pending` |
| 45.00, applied | price agreed last 45.00; the 50.00 superseded | 5.00 | `pending` |
| 40.00, applied | price agreed last 40.00; the 50.00 superseded | nothing | `settled` |
| 35.00, applied | price agreed last 35.00; the 50.00 superseded | nothing; money goes back | `refund_due` |

## 5. Rollback

The Finance link rolls back first. It holds nothing, so it can go while records exist; the start
rule then falls back to the open change alone. The rollback of the records refuses while the link
is installed. It drops everything, the start rule included, while no change is recorded. Once one is, it refuses and changes
nothing: a decided record is what a refund is worked out from, and an open one holds a deadline. A
note on a no-show that was let through counts the same. To
take the feature out of use then, revoke EXECUTE on `rab_material_change_open` from the service role,
and on nothing else. The refusals of this draft stay on after that (finding 39). The answer function and the sweep have to stay in use until no change is open:
an open change that can neither be answered nor run out would hold its booking's start for good
(tested). It restores no booking.
It is its own transaction, so the refusal also stops everything when the file is fed to plain `psql`
(tested), and it waits at most ten seconds for its locks; after a timeout or deadlock, run it again.

## 6. Verification

Local PostgreSQL 17.11 with PostGIS, disposable cluster, one cloned database: 59 of 59 pass. The
suite installs the draft, rolls it back empty, installs it again, does the same with the Finance
link (which refuses without Finance's function), and ends with the refused rollback. Concurrency: two declines at once; an acceptance served after the deadline beside the
sweep; a decline and a payment completing together, in both orders; a decline and an ordinary
cancellation at once; two changes arriving at once; an acceptance and a start at once.

PostgreSQL 16, hosted CI: the first version (14 tests) passed in run 51056066191 at `ecdd54eeb`, in
database shard 4 of 4. All four database shards of that run passed with nothing skipped. The run's
verdict is a failure because of two jobs this branch does not touch (the api-server unit suite and
the standalone checks), as in the earlier runs. The first version of the price rules (`eeac3ad4b`, 38 tests, since replaced) is in run 51068317172.
This version has not run there yet.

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

After the owner's decision to keep the agreed price apart from its payment, two steps. First
(`eeac3ad4b`) the draft stored a payment status for every price, reported by the payment owners,
and measured each new price from the last one it held no open payment for. Finance then asked that
payment status is not stored a second time, and the capture owner's contract already named
Finance's answer as the one source. So the stored status, the report function and the measured
price were taken out again. What stays: the price history in the views, the step an acceptance
names, the start rule, and a link that reads Finance's answer and stores nothing. The view
`rab_material_change_refund_basis` has the meaning it had before, with columns added.

After Finance read that version: a window the platform opened in which the Buddy then set a lower
price showed the platform as answerable and no agreement of the Buddy, so the reduction looked
unauthorised. The view now names who set the final price (`price_set_by`).

After the independent tests of the combined drafts: the older change route still set a new price in
place on a booking with a reviewed total and no quote version, with no record. The draft now refuses
that write (finding 7), and gives the price in force for checkout to compare with (finding 11). The
answer a person gets when a start or a price is refused is still the route's general failure
(finding 25).

After the independent code review of the combined drafts, six corrections:

| Fault | Now |
| --- | --- |
| An answer named a step and no change. Sent again after another window had opened, an acceptance accepted terms the traveller never saw, and a decline of the traveller's own request declined an imposed change and cancelled the booking | the answer names its change; a decided change returns its stored outcome and the open window is left alone |
| One booking whose cancellation another rule refused stopped the sweep for every booking, and its own expiry ended for a person to look at | the refusal is noted and the others are closed; the full basis is stored when the booking is ended, by whomever |
| A no-show reported after a window ran out and before the sweep took the full basis away | the report is refused while an imposed change is open or ran out |
| A lower price, or the old price, set in a window with nothing but a price left the window open, and silence cancelled the booking | the window ends at once |
| After a lower price the service could start while an earlier further payment could still be captured | the Finance link also asks the capture rule |
| The rollback said to revoke all functions to take the feature out of use, which left open changes stuck | only the recording of new changes is revoked |

After the review of the price rule, two more:

| Fault | Now |
| --- | --- |
| The price in force before any change was the reviewed total. A price that moved before the Buddy accepted moved only the booking's own total, so a later change was measured from the wrong price: a higher price could be applied as a reduction without asking the traveller | the booking's own total at agreement is the price in force; the price rule fixes it from then on |
| The price rule refused the add-on route's second write and left the add-on attached, in no total | a priced add-on is refused before it is stored |

After the review of those corrections, six more:

| Fault | Now |
| --- | --- |
| The traveller asked for a higher price and the Buddy answered with less, or repeated it. That counted as imposed, so silence cancelled the booking | imposed only above the higher of the agreed price and the price the traveller asked for |
| The older change route could move the date to before the deadline of an open window: on the day the booking could neither start nor be reported | date, time, length and service do not move by another way while a change is open |
| The no-show rule refused at the booking, after the route had stored its report against the other party | the report is refused before it is stored |
| A decline that another rule refused was stored nowhere, and could end for a person to look at | kept, and it ends as declined with a full basis |
| A request of the traveller's own that had run out held the start until the sweep came | it holds nothing |
| The sweep waited for bookings in deadline order and could deadlock with a job that locks them in another order | it never waits for a booking, and takes a limit |

After the next review, one fault that changed what an answer does, and five smaller ones:

| Fault | Now |
| --- | --- |
| The traveller asked for a higher price, the Buddy went above it, and the traveller, on a screen loaded before that, declined their own request. The decline was taken as a decline of imposed terms and cancelled the booking | a decline from before the window changed hands is refused |
| The Buddy went above the traveller's price and came back to it; the window stayed imposed and silence cancelled the booking | the window is handed back |
| The limit was the highest price the traveller ever asked for, not the last | the last |
| A request of the traveller's own that had run out still held the date and the length until the sweep came | it holds nothing |
| A kept decline was timed at the later cancellation, so the record could say the service might have begun | timed at the decline. The state and the price view show a kept decline |
| The advice for taking the feature out of use did not say that the refusals stay | it says so, and it is tested |

After the review of that commit, three more:

| Fault | Now |
| --- | --- |
| A window was imposed, the Buddy took the imposition back, and the traveller cancelled from a screen that still showed it. The record said the traveller's own cancellation, on the original policy | the record goes to a person, and the route can ask first (finding 40). The route change itself is not made here |
| The traveller asked for more hours at 60 and the Buddy agreed; the platform then set 45 alone, which is above the 40 in force | refused without the Buddy: the platform cannot go below a price the Buddy set or agreed to in the window |
| The traveller's own step that repeated an imposed price handed the window back to the traveller | only somebody else's step hands a window back |

After the review of that commit, four low points:

| Fault | Now |
| --- | --- |
| Once a window had been handed back, a traveller's step from while it was imposed counted as the price they asked for. A later imposed price was recorded as the traveller's own, and a decline restored where it should cancel with a full basis | the asked price has its own column (`traveller_ask_minor`) |
| The review record named the party that took the terms back, not the one that imposed them | the imposing party is stored at the hand-back (`handed_back_from`) |
| A handed-back window that had run out gave `needs_review` before the sweep and `restored` after it | `restored` in both cases |
| A Buddy's agreement named with a platform step that did not need it was not stored | stored whenever it is named, and it has to be this Buddy's |

After the owner's decision of 2026-12-22 that the traveller keeps the full refund when imposed terms are taken back:

| Before | Now |
| --- | --- |
| The traveller's cancellation in a handed-back window was recorded as `needs_review` | `declined`, basis `full`, with the party that had imposed as the reason. The record's initiator is `traveller` |
| `rab_material_change_cancellation_check` refused a screen from before the window last changed hands | it refuses a screen from before terms were first imposed (new column `imposed_from_step`), and a window that has ended. A hand-back alone changes nothing |

After the payments review, two price rules:

| Fault | Now |
| --- | --- |
| A coordinated booking attested and paid at 40 took an accepted increase to 45. The payment side refused the extra 5, and the service could not start | the increase is refused when it is recorded, and again at the acceptance for a booking that became coordinated meanwhile |
| A price cut after payment on a booking that is a stop of a Trail was applied at once, and its refund unfunded the Trail | every other price is refused on a Trail's stop |

After the review of that commit, three low points:

| Fault | Now |
| --- | --- |
| Between the deadline of a handed-back window and the sweep, the route check still approved a screen that showed the full basis, while the cancellation already followed the original policy | the check answers `terms_changed` there |
| After a hand-back a no-show could be reported before the deadline, which takes the traveller's cancellation away | refused until that deadline, at the report and at the booking |
| The state did not say that terms had been imposed or whose they were | `imposed_from_step` and `handed_back_from` are returned for an open window |

After the owner's decision that the full refund is kept until the service starts:

| Before | Now |
| --- | --- |
| The full refund ended with the window: at its deadline, when the Buddy went back to the price in force, or when the traveller dropped the request | kept until the service starts; a cancellation after the window has ended gets a record of its own with `kept_from` |
| The route check answered `terms_changed` for a handed-back window past its deadline | it answers that only when the start is reached, the traveller accepted terms since, nothing is kept, or a person has to decide |
| A no-show was refused in a handed-back window until its deadline | refused while the full refund is kept, which is until the start |
| | new: `rab_material_change_kept_basis(booking, at)`, read-only, for `service_role`; column `kept_from`, also in the refund-basis view; the rollback drops the function |

After the review of that commit:

| Fault | Now |
| --- | --- |
| For an ordinary booking the start was the one stored with the window. An older route can move the booking's date after the window has ended: moved later, the refund ended days before the service; moved earlier, it outlasted the real start and held a genuine no-show report | the start is read from the booking as it is now; a start given with the window counts only while the date and time it was given for still stand |
| Without a given start, the window's start is the earliest instant the date and time can be anywhere, so the refund ended up to 26 hours before the service | an estimate is never the start: full before the earliest instant, a person between the earliest and the latest, nothing from the latest on |
| The route check dropped a kept refund when the screen named a later window, while the cancellation still wrote a full basis | the check judges the booking |
| | new columns `start_given`, `made_from_date`, `made_from_time` on a window, fixed once written; `rab_material_change_kept_basis` also returns `until_latest` and `start`. Every booking has a date, so the case of no known start does not exist and is gone |

After the second review of that commit:

| Fault | Now |
| --- | --- |
| Inside the span the route check answered `terms_changed` whatever the screen showed, so a traveller was refused on every try until nothing was kept | `review_required`, and empty once the screen has said that a person decides (fourth argument of the check) |
| A change that ran out at a deadline equal to the start was recorded with delivery `unknown`, which holds a certain refund | an expiry of a booking still confirmed or scheduled is `not_started`, found by the sweep or by a cancellation |
| An open imposed change was judged after an earlier window's kept refund | judged first |
| A no-show report let through in the span left no trace | the kept refund of that moment is written into the report |
| A start given with a further step, or with a later record, was dropped | kept, once per window; a different one after that is refused |
| The document said 26 hours for every ordinary booking | 50 where the booking has no time of day |

After the third review, three low points:

| Fault | Now |
| --- | --- |
| With no change named, the check answered empty inside the span as well, so a traveller whose screen showed no change had the cancellation held without being told | `review_required` there too, also for a call with three arguments |
| The note for the person who decides was written onto the no-show report. One of the two no-show routes writes no such report, and a report is shown to the party who filed it | a record of its own, written with the booking's move, read by the service role only |
| Nothing failed if the record of a cancellation took the service's start from the window after the booking's date had moved | tested: a handed-back window that ran out unswept, a date moved later, a cancellation after the old start |
