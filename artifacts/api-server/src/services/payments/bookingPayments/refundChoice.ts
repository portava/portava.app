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
import { readRefunds } from "./confirmedTransfers.js";
import { outcome, refusal, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import type { BookingPaymentRecord, RefundRecord } from "./model.js";
import { alreadyHasMinor, heldForOutsideMinor, outsideKnown, overFrom, undecidedFailures } from "./refundAttempts.js";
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
  const taken: { readonly p: BookingPaymentRecord; readonly refunds: readonly RefundRecord[] }[] = [];
  for (const p of all.value.filter((x) => x.amountCapturedMinor > 0).sort((a, b) => a.attemptNo - b.attemptNo)) {
    // Read as the refund itself reads them: what is shown as left is what the refund compares with.
    const rows = await readRefunds(deps, p);
    if (!rows.ok) return UNREAD;
    taken.push({ p, refunds: rows.value });
  }
  /** What was asked for on the booking's other payments since this refund failed, and stands: it may have been made in its place. */
  const since = (p: BookingPaymentRecord, failed: RefundRecord): number => taken.filter((o) => o.p.id !== p.id).reduce((sum, o) => sum + o.refunds
    .filter((r) => (r.state === "requested" || r.state === "pending" || r.state === "succeeded") && Date.parse(r.createdAt) >= overFrom(failed)).reduce((n, r) => n + (r.amountMinor ?? o.p.amountCapturedMinor), 0), 0);
  const payments = [];
  for (const { p, refunds } of taken) {
    const { underWay, refunded, remaining, left } = leftToRefund(p, refunds), refundable = REFUNDABLE_STATES.includes(p.state), known = outsideKnown(refunds);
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
      /** What went back, also when the provider's report of it has not arrived yet. `refundNotReportedMinor` is that part of it. */
      refundedMinor: refunded,
      refundNotReportedMinor: refunded - p.amountRefundedMinor,
      refundUnderWay: underWay,
      underWayMinor: Math.max(0, p.amountCapturedMinor - remaining - refunded),
      /** Repaid outside the provider: what was entered for a refund that failed, or what the traveller has twice. No refund sends it again. */
      paidOutsideMinor: heldForOutsideMinor(refunds),
      /** That much of it Finance has confirmed, and that much may be there twice until Finance has looked. The rest was only entered: nothing says that it arrived. */
      confirmedOutsideMinor: known.confirmedMinor,
      perhapsTwiceMinor: known.perhapsTwiceMinor,
      /** What the traveller has, by a transfer, of refunds that failed again. A refund of this payment states the same figure, or it is refused (`already_has_money`). */
      alreadyHasMinor: alreadyHasMinor(refunds),
      /** Failed, and nobody has decided about it: the traveller may still be owed it, less what they have of it (`alreadyHasMinor`). */
      failedRefunds: undecidedFailures(p, refunds).map((r) => ({ refundId: r.id, amountMinor: r.amountMinor ?? p.amountCapturedMinor, alreadyHasMinor: r.hadTwiceMinor ?? 0, failedAt: new Date(overFrom(r)).toISOString(), refundedElsewhereSinceMinor: since(p, r) })),
      remainingMinor: refundable ? Math.max(0, left) : 0,
      inPayout: p.payoutId !== null,
    });
  }
  return outcome(200, { bookingId, choiceRequired: payments.filter((p) => REFUNDABLE_STATES.includes(p.state)).length > 1, payments });
}
