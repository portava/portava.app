# Buddy bookings: what is said about the payment, and asking for a refund

Owner decisions of 2026-12-18:

1. The Trail payment rule also holds for Buddy bookings: **nobody is told that a payment is cancelled while it can
   still be taken.**
2. The payment message is shown for **every** cancelled Buddy booking, with or without a Trail, and also when the trip
   or the route plan was deleted.
3. A traveller can **ask for a refund from the booking**. Required before launch.
4. A refund request ends **every** payment attempt that is still open with the processor, and stays pending until that is
   confirmed. Money that was taken goes through the refund process.

Proved with synthetic people, a local database and the fake processor. No hosted database, real processor or device was
used. There is no migration.

## The message

Cancelling a booking does not cancel its payment, which the processor captures by itself as soon as it is confirmed. The
booking is cancelled at once, as before, and the payer is told about the payment by itself: in the answer to the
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

Money comes back by a refund or by a lost dispute. A dispute can be over a part only, so the amounts that were lost are
read from the dispute record, and the rest still counts as taken.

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
   (`requestBookingRefund`, `cancelled_before_service`). It decides, not this code. What it refuses stays in the queue
   with the reason. After it has answered, the records are read again: money that no refund is on its way for is named.
4. The request closes by itself only when the records say that the payment ended or that the money came back.

| | What happens by itself | What a person decides |
| --- | --- | --- |
| Cancelled before its start, whenever it was asked or captured | Open attempts ended, money refunded in full, once | Nothing |
| Cancelled after the start, or the start is not known | Open attempts ended | The refund. The note says when the Buddy cancelled it |
| Not cancelled | Attempts from before the request ended. A payment started later is left alone. If it is then cancelled before its start, the refund goes on by itself | The refund |
| A second payment was taken as well, and the refund process covers only the first | The first is refunded | The second. The note says that money is held that no refund is on its way for |
| A refund that support made was never answered by the provider | Nothing is refunded, because it may have gone out. It goes on once Finance has settled it | Finance: `refund_outcome_unknown` in the report after an hour, `reconcile-refund` after 24 hours |
| The provider gave up on the refund | Nothing more is sent | Whether it is sent again |
| No payment on record, or settled already | Nothing | What the traveller means |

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
| `buddyCancelledPayment.test.ts` | The message over HTTP: every state, no trip, a deleted trip, no Trail, several attempts, disputes over a part, a read that never answers, two cancellations at once, the Buddy's view |
| `rentBuddyPaymentSlice.test.ts`, last block | The real checkout: a late and repeated webhook, a lost answer to a cancellation, a confirmation that arrives after the processor ended the payment |
| `buddyRefundRequest.test.ts` | The routes over HTTP with the real checkout, refund and webhook code: failed and several attempts, a processor that does not answer, a capture that arrives first or only after the start, a second payment taken, a refund that was never answered, an attempt without a reference, more than a day, words that are added, an interruption at each step, support taking over, a pile of reports by others, who may ask |
| `db/rabRefundRequests.db.test.ts` | The same on the migrated schema with separate worker processes: a worker stopped before and after the processor ended the payment, two workers and two sweeps at once, the books after a refund, support taking over in the middle, a capture after the start, 700 reports by somebody else with ids, notes and dates of their own, words added by two workers at once |
| `rentBuddyPaymentRules.test.ts` | The refund rule: cancelled before, at and after the start, and without a time |
| `refundRequest.component.test.tsx`, `bookingWrites.component.test.tsx`, `lateRescue.component.test.tsx` | The page, the booking and the late rescue panel: every state, two taps, lost replies, refusals, words that did not get in, who is offered it, and no "cleared" while a payment can still be taken |

The new tests fail on the code before this change. Every deliberate fault was caught: 60 on the server, 20 in the app.

Run the database suite on a migrated local database:

```
LOCAL_DB_URL=… SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
  node --import tsx/esm --test src/test/db/rabRefundRequests.db.test.ts
```

## For integration

- **This goes in with or after the Finance branch (`claude/finance-attempts`).** `openAttempts.ts` is byte for byte its
  file of commit `265f5bcc2` (sha256 `d712a14a8713…`), so both can be merged. With that branch the refund process
  covers every payment of a booking. Without it, only the first, and the request for a second one goes to a person.
  Once both are in, the call of `requestBookingRefund` in `refundRequests.ts` can also pass that branch's `worker: true`,
  which is a second guard against sending a failed refund again without a person. It does not compile without that branch.
- A trial merge with Finance commit `265f5bcc2` conflicts only in the `test` line of `package.json`. On it the server
  type-checks, these tests and that branch's 70 payment attempt tests pass, and so does the database suite with
  migrations 4392 to 4394 installed.
- `refunds.ts` is edited in one rule, `decideRefund`: a booking that was cancelled before its start. `model.ts` and
  `supabaseStore.ts` read `cancelled_at` for it. `checkout.ts`, `webhookProcessor.ts` and the provider adapters are not
  edited here.
- The booking page and the cancellation read the payments by themselves and not through the payment store, which also
  reaches the payouts. So `rentABuddy.ts` has no payout code behind it, and the list of what Buddy needs in the database
  (`v2SchemaCapability.ts`) is the release's own again.
- `db/rabRefundRequests.db.test.ts` is found by the local database job. It is not in `REQUIRED_DB_SUITES`, which is
  Codex's list.
- The `test` line of `artifacts/api-server/package.json` conflicts with other branches. Keep both sides.

## Not changed, and open

- **No button in the app issues a refund that support decides on.** Support sees the request there, and has to send
  `POST …/payment/refund` with `support_decision` by other means.
- Cancelling a booking does not ask the processor to end an open payment by itself. The refund request does.
- No screen starts a Buddy payment yet.
- The traveller gets no notification when a request is finished. The refund page shows it.
- The Buddy can see payment state in two older places: `payment_status` in `GET /me/buddy-requests`, and the late rescue
  panel.

## Before production

With a real processor's test environment: cancel and ask for a refund during a confirmation, for a payment the bank
refused, with a timeout, and with late and repeated webhooks. On physical phones: the messages, the refund page with the
keyboard open, and a lost connection while sending.

## Rollback

Revert the commits. Requests that were stored stay in the support queue as ordinary reports, with their notes. An older
app ignores the new fields, and says nothing for the words it does not know.
