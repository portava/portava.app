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
| `pending` | An attempt can still be captured. A declined one counts until the processor has ended it | It is still pending and may still go through. It was not cancelled or refunded |
| `captured` | Money was taken and has not all come back | It was taken and has not been fully refunded |
| `unknown` | The payments could not be read | We could not check it. One that was already started may still go through |
| absent | No payment, all of it refunded, or the processor's own `canceled` is on record | Nothing about a payment |

- It is read after the cancellation is saved, and again whenever the booking is opened.
- The Buddy is never told about the payment.
- **Scope:** the booking's trip has, or had, a Trail review. Other bookings answer as before. To widen
  it, remove that one condition in `cancelledBookingPayment.ts`.

## Tests

| Where | What |
| --- | --- |
| `buddyCancelledPayment.test.ts` | The routes over HTTP: every state, two cancellations at once, an attempt recorded during the cancellation, unreadable payments, the Buddy's view, the scope |
| `rentBuddyPaymentSlice.test.ts`, last block | The real checkout: a confirmation still on its way when the booking is cancelled, a late and repeated webhook, a lost answer to a cancellation, and a confirmation that arrives after the processor ended the payment |
| `bookingWrites.component.test.tsx` | The words in the app, and silence for a word it does not know |

Six deliberate faults were each caught.

## Not changed

- Cancelling a booking does not ask the processor to end an open payment. The payer's existing request
  (`POST …/payment/refund`, `cancelled_before_service`) does, and it says "cancelled" only after the
  processor's `canceled`. No screen calls it yet. No screen starts a Buddy payment yet either.
- Refunds, payouts and disputes.
- A booking whose trip was deleted has no trip any more, so it counts as out of scope.

## Before production

With a real processor's test environment: cancel during a confirmation, a timeout, and late and repeated
webhooks. On physical phones: the message after cancelling, and the line on the cancelled booking.

## Rollback

Revert the commit. Nothing is stored. An older app ignores both fields, and a newer app says nothing
when they are missing.
