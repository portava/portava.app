/**
 * refundChoice — the payments of a booking as support sees them before a refund (owner, 2026-12-22):
 *
 *   "Require explicit payment selection before issuing a refund. Show payment date, method, amount and remaining
 *    refundable balance."
 *
 * It only reads. The refund itself, and the refusal without a choice, are in refunds.ts. The time and the method come from the
 * provider each time and are not stored: the kind and, for a card, its brand. Card digits are not passed on (OD-PAY-8).
 */
import { intentHandle, type PaymentIntentSnapshot } from "../PaymentProvider.js";
import { outcome, refusal, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import type { BookingPaymentRecord } from "./model.js";
import { paidOutsideMinor } from "./refundAttempts.js";
import { leftToRefund, REFUNDABLE_STATES } from "./refunds.js";

const UNREAD = refusal(503, "degraded_unavailable", "The payments of this booking could not be read. Please try again.");

/** The payment as the provider has it now, or null when it does not answer. */
async function atProvider(deps: PaymentSliceDeps, p: BookingPaymentRecord): Promise<PaymentIntentSnapshot | null> {
  if (!p.intentRef) return null;
  const read = await deps.provider.getPaymentIntent(intentHandle({ intentRef: p.intentRef, chargeModel: p.chargeModel, recipientRef: p.recipientRef }));
  return read.status === "ok" ? read.value : null;
}

/** Every payment of the booking that took money, oldest attempt first. */
export async function listRefundChoices(deps: PaymentSliceDeps, bookingId: string): Promise<SliceOutcome> {
  const booking = await deps.store.loadBooking(bookingId);
  if (!booking.ok) return UNREAD;
  if (!booking.value) return refusal(404, "not_found", "Booking not found.");
  const all = await deps.store.listPaymentsForBooking(bookingId);
  if (!all.ok) return UNREAD;
  const payments = [];
  for (const p of all.value.filter((x) => x.amountCapturedMinor > 0).sort((a, b) => a.attemptNo - b.attemptNo)) {
    const rows = await deps.store.listRefundsForPayment(p.id);
    if (!rows.ok) return UNREAD;
    const { underWay, left } = leftToRefund(p, rows.value), refundable = REFUNDABLE_STATES.includes(p.state);
    const now = await atProvider(deps, p);
    payments.push({
      paymentId: p.id,
      state: p.state,
      /** When the provider took the money. Null where it does not say so: then only the start of the attempt is known. */
      paidAt: now?.capturedAt ?? null,
      startedAt: p.createdAt,
      /** Null: the provider did not answer, or does not say it. */
      method: now?.paymentMethod ?? null,
      currency: p.amount.currency,
      amountMinor: p.amountCapturedMinor,
      refundedMinor: p.amountRefundedMinor,
      paidOutsideMinor: paidOutsideMinor(rows.value),
      refundUnderWay: underWay,
      remainingMinor: refundable ? Math.max(0, left) : 0,
      inPayout: p.payoutId !== null,
    });
  }
  return outcome(200, { bookingId, choiceRequired: payments.filter((p) => REFUNDABLE_STATES.includes(p.state)).length > 1, payments });
}
