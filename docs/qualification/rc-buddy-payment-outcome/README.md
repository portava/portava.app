# Buddy bookings: what is said about the payment, ending it, and asking for a refund

Owner decisions of 2026-12-18:

1. The Trail payment rule also holds for Buddy bookings: **nobody is told that a payment is cancelled while it can
   still be taken.**
2. The payment message is shown for **every** cancelled Buddy booking, with or without a Trail, and also when the trip
   or the route plan was deleted.
3. A traveller can **ask for a refund from the booking**. Required before launch.
4. A refund request ends **every** payment attempt that is still open with the processor, and stays pending until that is
   confirmed. Money that was taken goes through the refund process.
5. **Cancelling the booking ends its payment too**, whoever cancels (the traveller, the Buddy, an administrator, the
   system) and without a refund request. The cancellation is stored even if the processor is slow, the order to stop is
   stored and repeated until it is confirmed, and until then the payer reads "pending". A capture at the same moment
   goes to the normal refund rules.

Owner decisions of 2026-12-19:

6. **The Buddy cancels after the start: the full refund goes out by itself, with no person first.** This is OD-PAY-5
   (`docs/ops/owner-decisions-20261004.md`): "Refund in full when the provider cancels, the service is unavailable, or a
   safety issue is upheld." **When the time of the start is missing, nothing is refunded by itself**: support decides, and
   the traveller reads that somebody will look at it. A missing time of the cancellation is treated in the same way.
7. **The Buddy cancels: money that was already paid goes back too, without a request**, before and after the start and
   whenever it was paid. **If an earlier refund of it failed, or there was a dispute about the payment, a person looks at it
   first**, also when the dispute is closed or Portava won it. When anybody else cancels, only what was taken after the
   cancellation goes back by itself, and the traveller asks for what was paid before, as until now.

Proved with synthetic people, a local database and the fake processor. No hosted database, real processor or device was
used. There is no migration.

## The message

The processor captures a payment by itself as soon as the payer has confirmed it, so cancelling a booking can come too
late for its payment. The booking is cancelled at once, as before, and the payer is told about the payment by itself: in the answer to the
cancellation (`payment`), on the cancelled booking (`cancelledPayment`), and on the refund page. Neither field is ever
sent to the Buddy.

| Value | When | The payer reads |
| --- | --- | --- |
| `none` | No attempt ever reached the processor | No payment was started in the app |
| `ended` | The processor's own `canceled` is on record for every attempt, and nothing was taken | It was cancelled by the payment provider. No money was taken |
| `returned` | All the money that was taken came back, and nothing is open | It was taken and the money was returned |
| `pending` | Nothing was taken, and an attempt can still be captured. A failed one counts until the processor has ended it | It is still pending and may still go through. It was not cancelled or refunded |
| `captured` | Money was taken and has not all come back. Nothing else is open | It was taken and has not been fully refunded |
| `captured_and_pending` | The same, and another attempt can still be captured | The same. Another payment is still pending and may also go through |
| `returned_and_pending` | The money came back, and another attempt can still be captured | The money was returned. Another payment is still pending and may still go through |
| `unknown` | The payments could not be read, or not within 2 seconds | We could not check it. One that was already started may still go through |

When the Buddy cancelled and money is still here (`captured`, `captured_and_pending`), a second field, `moneyBack`, says what
becomes of it. It is on the cancelled booking and on the refund page, for the traveller only:

| `moneyBack` | When | The payer reads, after the text above |
| --- | --- | --- |
| `by_itself` | Nothing is in the way. It uses the same checks as the code that asks for the refund | Your Buddy cancelled, so the money that was taken is being returned to you. You do not need to ask for it |
| `support` | An earlier refund failed, there is or was a dispute, a time is missing, or support has it for another reason | Your Buddy cancelled. Our support team checks this payment before any money is returned. You do not need to ask for it |
| Not sent | Support has closed it and the money is still here, it was cancelled more than 30 days ago, or it cannot be read within 2 seconds | Nothing more |

It never says that the money was returned before it was. Before cancelling, the Buddy reads that the traveller's money is
returned without a request, and when support looks at it first. The payment page says the same.

Money comes back by a refund or by a lost dispute. A dispute can be over a part only, so the amounts that were lost are
read from the dispute record, and the rest still counts as taken.

## Cancelling ends the payment

`cancelledBookingStop.ts`. It uses `endBookingAttempts` of the Finance branch, as a refund request does, so there is one
way in which a payment is ended.

1. **The order to stop is the cancelled booking itself, with a payment that can still be taken.** Both are on record in
   the same write that cancels the booking. So it covers every way of cancelling, also those in the database alone
   (service plans, rescues, deadlines), bookings that were cancelled earlier, and an interruption at any moment. There is
   no separate list that could miss one, and no migration.
2. Where a route cancels, it asks the processor at once, after the cancellation was stored. Only the traveller's answer
   waits for it, at most 2 seconds, so that it can already say `ended`. A processor that is slow, refuses or is silent
   changes nothing about the cancellation.
3. The Buddy sweep (every 15 minutes by default) asks for everything that is left, after it has worked on the refund
   requests: up to 50 bookings or 2 minutes at a time. The next one goes on where it stopped, so payments that never end
   do not stand in front of the others. After a restart it begins at a random place, for the same reason. It does not depend on the refund page, on a refund request, or on Rent a Buddy
   being switched on.
4. An attempt that did not end is marked `provider_cancel_owed`, which the Finance branch's report names
   `payment_end_not_confirmed`.
5. **Taken all the same**: the refund process is asked once it is on record, by its own rules.
6. **Paid before, and the Buddy cancelled**: it is asked for in the same turn, at once by the route and otherwise by the sweep.
   Each payment of the booking is decided and asked for by itself (`RefundRequest.paymentId`).

### Every way a Buddy booking becomes cancelled

The list comes from the code and from the functions of a database with all migrations up to 4390. The statuses are
`cancelled`, `cancelled_by_traveler` and `cancelled_by_buddy`. Each line with "at once" is also covered by the sweep.

| Who | Where | The processor is asked |
| --- | --- | --- |
| Traveller, or the Buddy of an unquoted booking | `POST …/bookings/:id/cancel` | At once |
| Buddy gives a quoted booking up | `…/appointment-actions`, `release` (`rab_quote_action`) | At once |
| Buddy withdraws from a late booking | `…/late-rescue`, `withdraw` (`rab_withdraw_unserved`) | At once |
| Traveller closes a late booking | `…/late-rescue`, `close` (`rab_close_late_rescue`, `rab_end_unserved`) | At once |
| Traveller asks for a replacement | `…/late-rescue`, `elect` (`rab_elect_replacement`, `rab_open_pilot_rescue`) | At once |
| Provider reports the assignment as lost | `…/sources/bookings/:id/assignment-unavailable` (`rab_assignment_unavailable`) | At once |
| Traveller discards a service plan | `…/service-plans/:id/decisions`, `discard` (`rab_plan_discard`) | At once, for each booking of the plan |
| Administrator or support decides a dispute for the traveller | `POST …/admin/bookings/:id/resolve-dispute` | At once |
| System: a late booking runs out, or is replaced | `rab_expire_late_rescues`, `rab_end_unserved` | By the sweep. The first runs in the same sweep, just before it |
| System: a service plan runs out | `rab_expire_service_plans` | By the sweep, the same |
| System: another booking of a handoff plan ends | trigger `rab_plan_end_segment` | By the sweep |
| System: the Buddy is suspended, fails a check or changes their evidence | triggers `rab_pilot_profile_loss`, `rab_party_evidence_changed`, `rab_pilot_provider_loss` (`rab_pilot_buddy_loss`, `rab_open_pilot_rescue`) | By the sweep |

No open payment can exist, or nothing is cancelled:

| Where | Why |
| --- | --- |
| `rab_plan_confirm_selection`, the dates that were not chosen | It cancels only `requested` bookings. A payment starts only for `confirmed` and `scheduled` ones. The sweep would find one all the same |
| `declined` and `expired` | Set only from a state before the booking was accepted, for the same reason |
| `rentABuddyMarketplace.ts`, line 2374, and the older list in `rentABuddy.ts` | They cancel a place on the waiting list (`rent_buddy_waitlist`), not a booking |
| Deleting an account or a trip | Neither cancels a booking. One with a payment on record cannot be deleted (foreign key) |
| Completed, disputed and no-show | Not cancelled. The payment stays as it is until a dispute is decided |

| Cancelled | Taken after that | Paid before that |
| --- | --- | --- |
| By the Buddy, before the start | Refunded in full, once | **The same, without a request** |
| By the Buddy, after the start | Refunded in full, once (`provider_cancelled`) | **The same, without a request** |
| By anybody else, before the start | Refunded in full, once | The traveller asks for it. Refunded in full |
| By anybody else, after the start | The rules refuse it. The traveller is offered to ask, and support decides | The same |
| By the Buddy, and the time of the start or of the cancellation is not known | Put into the support queue, once | The same |
| By anybody else, and the time of the start is not known | Put into the support queue, once | The traveller asks for it. Support decides |
| By anybody else, and the time of the cancellation is not known | Put into the support queue once the start has passed, because nobody can say whether it was paid before. Until then all of it is due when the traveller asks | The same |

### When a person looks first

Whatever would go back by itself according to this table goes to the support queue instead, once, when for that payment

- any refund failed or was cancelled at the provider, also one that support made, or
- there is any dispute on record, open or closed, won or lost, or
- the refund process refuses it for good, such as when the Buddy was already paid.

**A dispute that Portava won** puts the payment back to `succeeded`, as if there had been none. It is recognised by its entry
in the dispute record (`disputes`, migration 4344), which stays. Disputes that were closed before 4344 have no entry there.
What a lost dispute took is not counted as money that is still here, so a payment that was lost whole needs nobody.

The entry is written with its reason in one write, so an interruption cannot leave one that the sweep would take for a
request of the traveller. A request of the traveller that is under way is enough. After support has closed it, it is not put
there again. If a person has asked for the refund again in the meantime, it is on its way and nobody is called.

It makes no difference who is first: when the Buddy cancelled, a request of the traveller does not go around the person
either. When somebody else cancelled, the traveller's own request still goes through the rules as before, also after a
dispute. One payment that waits for a person, or that cannot be read, does not hold up another one of the same booking.

**"Taken after that" is read from the books.** The entry of a capture (`payment_transactions`, key
`rabpay:<payment>:captured:<n>…`) holds the provider's time of the first report of that capture, and the time at which it was
booked. Neither ever changes: later charges, failed refunds and disputes have entries of their own. Money goes back by
itself only if it was booked since the cancellation, **and** taken no earlier than 5 seconds before it. The 5 seconds are for
two clocks that differ. So money that was paid before the cancellation goes back when the traveller asks, whenever the report
reaches us. If the times cannot be read, nothing is refunded on a guess, and the next sweep tries again.

For the Buddy's cancellation these times do not matter. `goesBackByItself` in `cancelledBookingStop.ts` is the one place that
decides what goes back without a request.

A payment is looked at for 30 days after it was last written, and when the Buddy cancelled for 30 days after the cancellation,
however long ago it was paid. A refund that the provider gave up on is never sent again by itself. The system passes
`worker: true`, so the Finance branch refuses it too (`refund_failed_before`).

### The times that the rules use cannot move afterwards

- A change request can no longer be accepted once the booking is over or has started. The condition is on the write too. A
  new date on a cancelled booking would otherwise have changed whether it was cancelled in time. Declining still works.
- A dispute that support decides for the traveller now stores the time of the cancellation. Before, it was missing.
- **Open:** closing a late booking (`rab_end_unserved`, 4207) writes `cancelled` and a new time over an earlier
  cancellation, also over `cancelled_by_buddy`. For the traveller who then asks, an early cancellation by the Buddy looks like a
  late one by the system, and support has to decide. The closing has its own worker, which asks for the full refund
  (`service_unavailable`), so the money does not depend on it. Keeping the first time and status needs a migration.
  Until then there is one gap: the Buddy had cancelled, the refund was stored, the provider did not answer, and the late
  booking is closed before the next sweep. The sweep then no longer counts it as cancelled by the Buddy, and the rescue
  worker's own refund waits behind the stored one. Finance's report names a refund without an answer.

### Who asked for the refund

`requested_by_role` in `rent_buddy_payment_refunds`:

| Who asked | Role | Party |
| --- | --- | --- |
| The traveller, with a refund request | `traveler` | The traveller |
| The Buddy, through the older refund route | `buddy` | The Buddy |
| The system, when the booking is cancelled or in the sweep | `admin` | None |
| Support | `admin` | None |

The reason stays the cancellation: `provider_cancelled` or `cancelled_before_service`. The system has no role of its own,
because the table allows only these three (3931). The late rescue worker is recorded as `admin` without a party in the same way.
Support's own decisions have the reason `support_decision`. Only support's press of one of the two reasons above looks the same
as the system's. Telling them apart needs a migration. Whoever asks later, or at the same moment, means the same refund, so it
keeps the name of the first.

## Asking for a refund

In the app: booking, "Ask for a refund". It is also offered right after cancelling when money is or can still be taken.

```
GET  /api/rent-a-buddy/bookings/:bookingId/refund-request
POST /api/rent-a-buddy/bookings/:bookingId/refund-request   { reason, details?, after? }
```

1. The request is stored first, in the support queue that exists (`rent_buddy_support_reports`, `refund_request`). An
   interruption loses neither the request nor the work on it.
2. Every attempt that can still be captured is ended at the processor. It is recorded as ended only after the
   processor's own `canceled`. One that fails or does not answer is asked again by the Buddy sweep (every 15 minutes by default).
3. Money that was taken for a booking that is **cancelled** goes through the existing refund process
   (`requestBookingRefund`, with `cancelled_before_service`, or `provider_cancelled` when the Buddy cancelled after the
   start). It decides, not this code. What it refuses stays in the queue with the reason. After it has answered, the records are read again: money that no refund is on its way for is named.
4. The request closes by itself only when the records say that the payment ended or that the money came back.

| | What happens by itself | What a person decides |
| --- | --- | --- |
| Cancelled before its start, whenever it was asked or captured | Open attempts ended, money refunded in full, once | Nothing |
| Cancelled by the Buddy, at any time | Open attempts ended, money refunded in full, once, also without a request | Nothing, unless a refund failed or there was a dispute |
| Otherwise cancelled after the start | Open attempts ended | The refund |
| The time of the start or of the cancellation is not known, whoever cancelled | Open attempts ended. If money was taken and nobody asked, the request is put into the queue | The refund |
| Not cancelled | Attempts from before the request ended. A payment started later is left alone. If it is then cancelled before its start, the refund goes on by itself | The refund |
| A second payment was taken as well | Each is refunded, once | Only one that has something in its way. If money is held that no refund is on its way for, the note says so |
| A refund that support made was never answered by the provider | Nothing is refunded, because it may have gone out. It goes on once Finance has settled it | Finance: `refund_outcome_unknown` in the report after an hour, `reconcile-refund` after 24 hours |
| The provider gave up on the refund | Nothing more is sent | Whether it is sent again |
| No payment on record, or settled before it was asked for | Nothing | What the traveller means |

"Cancelled before its start" is judged by the time that the server wrote when it cancelled the booking (`cancelled_at`).
Before, it was judged by the time of the refund, so a capture that was reported after the start kept the money of a
booking that had been cancelled in time.

Nothing waits for ever. The sweep goes on asking, and a person is told to look as well:

- after a day without the provider's word on an attempt or on the refund, counted from the request or the cancellation,
  whichever is later, with the provider's last answer;
- at once, when an attempt has no reference from the provider and the provider cannot say whether it has one;
- when our own records could not be read for a day, or nothing was done for a day.

### The request in the support queue

- A note that the server wrote starts with `Automatic` and ends with a code made from its text, such as
  `(auto 1a2b3c4d)`. The server goes on only with a request whose note has the right code and whose status is open.
  Changing the status or a single letter of the note takes it over: nothing is then done by itself, and what support
  wrote stays. The code is a checksum and no secret. It guards against overwriting a person, not against an attacker.
- Notes are never sent to the traveller.
- `after` names the finished request that the traveller saw. Repeated presses are one request, also on two servers, and
  within 10 seconds the provider is not asked again.
- New words for a request that is under way are added to it, with the time, also while support reads it. `received` in
  the answer says whether they are in there. The page keeps them when they are not.
- Only the traveller of the booking can ask. The Buddy is refused, and anybody else learns nothing.
- Until 72 hours after completion: the queue's existing limit for this category. Before completion there is none.
- The database lets any signed-in person store reports of their own, with any id, note and date. So a request does not
  depend on its id being free, each report that the sweep looks at goes behind the others first, a booking has one turn
  in a sweep, and a report that is not from the booking's traveller is noted as such and left to a person.

## Tests

| Where | What |
| --- | --- |
| `buddyCancelledPayment.test.ts` | The message over HTTP: every state, no trip, a deleted trip, no Trail, several attempts, disputes over a part, a read that never answers, two cancellations at once, the Buddy's view. Every route that cancels asks the processor, after the cancellation was stored, and not when it was refused |
| `rentABuddyAdminResolveDisputeFavorTraveler.test.ts`, last block | The same for a dispute: only when the booking is cancelled by it |
| `rentBuddyPaymentSlice.test.ts`, last block | The real checkout: a late and repeated webhook, a lost answer to a cancellation, a confirmation that arrives after the processor ended the payment |
| `buddyRefundRequest.test.ts` | The routes over HTTP with the real checkout, refund and webhook code: failed and several attempts, a processor that does not answer, a capture that arrives first or only after the start, a second payment taken, a refund that was never answered, an attempt without a reference, more than a day, words that are added, an interruption at each step, support taking over, a pile of reports by others, who may ask. Cancelling without a request: each canceller, a processor that is down or never answers, an interruption before it was asked, a capture before, during and after, two attempts both taken, after the start, a refund that failed, a checkout still at work, a request at the same time, hundreds that never end. Paid before: one more report of the same amounts, a failed refund, a dispute that was won, 30 seconds and 3 seconds before, reported late. The Buddy cancels after it was paid: before and after the start, paid months before, the traveller asks first, a dispute that is open, won or lost, a refund that failed before or after, a Buddy who was paid already, a missing time, records that cannot be read, an entry for support that cannot be stored. Two payments taken, before and after the cancellation, for each canceller. The two lists of the sweep, page by page. The clocks. Times that cannot be read or are missing. Who asked, also at the same moment |
| `db/rabCancelledBookingStop.db.test.ts` | The same on the migrated schema with separate worker processes: cancelled in the app and in the database alone, each route and each database function in the list above, with Rent a Buddy switched off during the sweep, a worker stopped before and after the processor ended the payment, two cancellations and two sweeps at once with a capture, the books after the refund, a capture from before that is reported late, a missing start, the 30 days, 450 attempts in front. The Buddy cancels after it was paid: before and after the start, a worker that stops while it asks for the refund, paid 90 days before, a dispute that is open or won, a refund that failed, two payments taken |
| `db/rabRefundRequests.db.test.ts` | The same on the migrated schema with separate worker processes: a worker stopped before and after the processor ended the payment, two workers and two sweeps at once, the books after a refund, support taking over in the middle, a capture after the start, 700 reports by somebody else with ids, notes and dates of their own, words added by two workers at once |
| `rentBuddyPaymentRules.test.ts` | The refund rule: cancelled before, at and after the start, and without a time |
| `refundRequest.component.test.tsx`, `bookingWrites.component.test.tsx`, `lateRescue.component.test.tsx` | The page, the booking and the late rescue panel: every state, two taps, lost replies, refusals, words that did not get in, who is offered it, and no "cleared" while a payment can still be taken |

The new tests fail on the code before this change. Every deliberate fault was caught: for the message and the refund
request 60 on the server and 20 in the app, for ending the payment on cancellation 38, and for the money that goes back when
the Buddy cancelled 32 of 33. The last one only drops a check that saves the booking page three reads, and another check has
the same effect.

Run the database suite on a migrated local database:

```
LOCAL_DB_URL=… SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
  node --import tsx/esm --test src/test/db/rabRefundRequests.db.test.ts src/test/db/rabCancelledBookingStop.db.test.ts
```

## For integration

- **This goes in with or after the Finance branch (`claude/finance-attempts`).** `openAttempts.ts` is byte for byte its
  file of commit `265f5bcc2` (sha256 `d712a14a8713…`), so both can be merged.
  `RefundRequest.worker` is declared here with that branch's own words, and is read only there.
- `RefundRequest.paymentId` is new, and is the only change in `refunds.ts` for decision 7: one function that reads the
  payments asked for, and one line that calls it. Nothing else in the refund process knows about it. Without it, a request
  for a booking with two captured payments took the first one (this branch) or both (Finance), so a payment from before the
  traveller's cancellation went back together with one from after it.
- **The release must not have this branch without Finance.** Only there is the race with a checkout that is still at work closed.
- A trial merge with Finance commit `515993801` conflicts in the `test` line of `package.json` and in the list
  `unappliedSchemaReads.json` (keep both sides of each). On it the server type-checks, 536 tests around Buddy payments
  pass, and with its migrations up to 4406 installed so do all 17 database suites about Buddy refunds, payments, disputes,
  losses and payouts, both suites here among them. Finance's other database suites were not run on it.
- There a refund that a server was just sending is left alone for 3 minutes (`REFUND_LEASE_MS`), also when that server stopped. The next
  sweep after that goes on with it.
- `refunds.ts` is edited in two rules. `decideRefund`: a booking that was cancelled before its start. `decideRefund` and
  `refundPermission`: the traveller may ask for `provider_cancelled` when our own record says that the Buddy cancelled, with
  both times. Before, that request was sent in the Buddy's name. `ledgerPostings.ts` and `ledgerAdapter.ts` can also read the
  first capture of a payment. `model.ts` and
  `supabaseStore.ts` read `cancelled_at` for it. `checkout.ts`, `webhookProcessor.ts` and the provider adapters are not
  edited here.
- The booking page and the cancellation read the payments by themselves and not through the payment store, which also
  reaches the payouts. So `rentABuddy.ts` has no payout code behind it, and the list of what Buddy needs in the database
  (`v2SchemaCapability.ts`) is the release's own again.
- `db/rabRefundRequests.db.test.ts` and `db/rabCancelledBookingStop.db.test.ts` are found by the local database job. They
  are not in `REQUIRED_DB_SUITES`, which is Codex's list.
- The `test` line of `artifacts/api-server/package.json` conflicts with other branches. Keep both sides.

## Not changed, and open

- If the first report of a capture never reaches the books, the time of a later one counts as the time it was taken.
- **No button in the app issues a refund that support decides on.** Support sees the request there, and has to send
  `POST …/payment/refund` with `support_decision` by other means.
- No screen starts a Buddy payment yet.
- The traveller gets no notification when a request is finished. The refund page shows it.
- The Buddy can see payment state in two older places: `payment_status` in `GET /me/buddy-requests`, and the late rescue
  panel.

## Before production

With a real processor's test environment: cancel, and ask for a refund, during a confirmation, for a payment the bank
refused, with a timeout, and with late and repeated webhooks. On physical phones: the messages, the refund page with the
keyboard open, and a lost connection while sending.

## Rollback

Revert the commits. A payment that is still open for a cancelled booking is then ended only when the traveller asks for a
refund. Requests that were stored stay in the support queue as ordinary reports, with their notes. An older
app ignores the new fields, and says nothing for the words it does not know.
