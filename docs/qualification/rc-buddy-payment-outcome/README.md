# Buddy bookings on a trip with a Trail: what is said about the payment

Owner decision 7 of 2026-12-18: apply the Trail payment rule to Buddy bookings on trips with a Trail,
as a separate change. **Nobody is told that a payment is cancelled while it can still be taken.**

Proved with synthetic people and the fake processor. No hosted database, real processor or device was
used. There is no migration.

## Before

Cancelling a booking answered `{"ok": true}` and the app said "Your booking has been cancelled".
Neither mentioned the payment. A Buddy payment is captured by the processor itself as soon as it is
confirmed, so one that was on its way could still be taken after that message.

## Now

The booking is cancelled at once, as before. The payer is then told about the payment by itself, in
the answer to the cancellation (`payment`) and on the cancelled booking (`cancelledPayment`), also when the
Buddy or somebody else cancelled it.

| Value | When | The payer reads |
| --- | --- | --- |
| `pending` | Nothing was taken, and an attempt can still be captured. A declined one counts until the processor has ended it | It is still pending and may still go through. It was not cancelled or refunded |
| `captured` | Money was taken and has not all come back. Nothing else is open | It was taken and has not been fully refunded |
| `captured_and_pending` | The same, and another attempt can still be captured | It was taken and has not been fully refunded. Another payment is still pending and may also go through |
| `returned_and_pending` | All the money that was taken came back, and another attempt can still be captured | The money was returned. Another payment is still pending and may still go through |
| `unknown` | The payments could not be read, or not within 2 seconds | We could not check it. One that was already started may still go through |
| absent | No payment, all of it returned, or the processor's own `canceled` is on record | Nothing about a payment |

Money comes back by a refund or by a lost dispute. A dispute can be over a part only, so the amounts
that were lost are read from the dispute record, and the rest still counts as taken.

- It is read after the cancellation is saved, and again whenever the booking is opened.
- Neither new field is ever sent to the Buddy.
- Before cancelling, and in the checkout's policy, the app says that the payment is separate, may still
  go through, and is not refunded by itself. The policy is unchanged.
- **Scope:** the booking's trip has, or had, a Trail review. Other bookings answer as before. To widen
  it, remove that one condition in `cancelledBookingPayment.ts`.

## Tests

| Where | What |
| --- | --- |
| `buddyCancelledPayment.test.ts` | The routes over HTTP: every state, several attempts in any order, disputes over a part, a read that never answers, a Trail review that is no longer active, two cancellations at once, an attempt recorded during the cancellation, unreadable payments, the Buddy's view, the scope |
| `rentBuddyPaymentSlice.test.ts`, last block | The real checkout: a confirmation still on its way when the booking is cancelled, a late and repeated webhook, a lost answer to a cancellation, a confirmation that arrives after the processor ended the payment, and a first attempt that is taken after a second was opened |
| `bookingWrites.component.test.tsx` | The words in the app, and silence for a word it does not know |

Twelve deliberate faults were each caught.

## Not changed, and open

- **The message goes when the Trail review goes.** Deleting the route plan or the trip deletes the review,
  and the booking is then out of scope, although it keeps its `trip_id`. Waiting for the owner: should the
  message be shown for every cancelled Buddy booking?
- Cancelling a booking does not ask the processor to end an open payment. The payer's existing request
  (`POST …/payment/refund`, `cancelled_before_service`) does that for a payment that waits for the payer
  or is being processed, and says "cancelled" only after the processor's `canceled`.
- That request does not end a **failed** attempt whose payment the processor still keeps open, unless an
  earlier cancellation of it is on record as owed. It answers 409 "No payment was taken", and the payer
  keeps reading `pending`. That is the safe word, but nothing ends it. The change belongs in `refunds.ts`.
- No screen sends that request, and no screen lets the payer ask support for a refund of a booking. The
  app says "contact support". No screen starts a Buddy payment yet either.
- The Buddy can see payment state in two older places: `payment_status` in `GET /me/buddy-requests`, and
  the late rescue panel.
- Refunds, payouts and disputes.

## Before production

With a real processor's test environment: cancel during a confirmation, a timeout, and late and repeated
webhooks. On physical phones: the message after cancelling, and the line on the cancelled booking.

## Rollback

Revert the commit. Nothing is stored. An older app ignores both fields, and a newer app says nothing
when they are missing.
