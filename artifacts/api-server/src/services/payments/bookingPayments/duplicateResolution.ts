/**
 * Finance decides about a booking that was paid twice (owner, 2026-12-22; duplicateDecisions.ts has the rule).
 *
 * THE OPERATOR SAYS WHICH PAYMENT AND WHY: this one was one too many, or this one takes the place of that one. What became
 * of the money is read from the provider here, and worked out from that reading and from our records in the database, which
 * checks the operator again, locks the booking, its payments and the Buddy's payouts, and writes the decision.
 *
 * NOTHING IS REFUNDED, RELEASED OR PAID from here, and no payment is changed by the decision. It only lets the planner see
 * one payment where it saw two. Where the Buddy's loss on the first payment had been written off, the database takes that
 * back in the same step, up to what the payment that stays brings (owner, 2026-12-22). The write-off itself stays as it was
 * written. Running it again answers with the decision that is on record.
 */
import { intentHandle } from "../PaymentProvider.js";
import { outcome, refusal, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import type { BookingPaymentRecord, Read } from "./model.js";
import { admitOperator, financeRead, isFinanceOperator } from "./refundReconciliation.js";
import { financeSelect, toPayment } from "./supabaseStore.js";
import { bookIntent } from "./webhookProcessor.js";

/** The provider's word on the payment that would count for nothing, as rab_resolve_duplicate takes it and the record keeps it. */
export interface DuplicateEvidence {
  readonly provider: string;
  readonly account: string | null;
  readonly intentRef: string;
  readonly currency: string;
  readonly livemode: boolean;
  readonly capturedMinor: number;
  readonly refundedMinor: number;
  readonly requestIds: readonly string[];
  readonly checkedAt: string;
}

export interface DuplicateFinance {
  isOperator(userId: string): Promise<Read<boolean>>;
  load(paymentId: string): Promise<Read<BookingPaymentRecord | null>>;
  resolve(d: { readonly operatorUserId: string; readonly paymentId: string; readonly replacesId: string | null; readonly reason: string; readonly seen: string; readonly evidence: DuplicateEvidence }): Promise<Read<Record<string, unknown>>>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the service-role client, untyped as in supabaseStore.ts
export function supabaseDuplicateFinance(sc: any): DuplicateFinance {
  return {
    isOperator: (userId) => isFinanceOperator(sc, userId),
    load: (paymentId) => financeRead(financeSelect.payment(sc).eq("id", paymentId).maybeSingle(), (r) => (r ? toPayment(r as Record<string, unknown>) : null)),
    resolve: (d) => financeRead(sc.rpc("rab_resolve_duplicate", { p_operator: d.operatorUserId, p_payment: d.paymentId, p_replaces: d.replacesId, p_reason: d.reason, p_seen: d.seen, p_evidence: d.evidence }),
      (v) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : { refused: "unreadable_answer" })),
  };
}

const REFUSED: Record<string, readonly [number, string]> = {
  not_a_finance_operator: [403, "Only a Finance operator can decide this."],
  own_booking: [403, "This is a booking of your own. Another Finance operator has to decide it."],
  invalid_request: [400, "One payment, or two different ones of the same booking, and a reason of 5 to 2,000 characters are required."],
  not_found: [404, "There is no such payment of this booking."],
  already_decided: [409, "Finance has already decided otherwise about one of these payments, and that decision stands."],
  changed_since: [409, "This payment changed while the provider was being read. Run this again."],
  not_a_duplicate: [409, "No other payment of this booking took money that still counts."],
  replacement_required: [409, "This payment pays for the booking, and the one that would stay is only a second payment. Decide that the other one takes its place. If that one is for another amount it cannot: refund it, and then decide that it was one too many."],
  not_the_same_terms: [409, "The two payments are not about the same price for the same Buddy, so one cannot take the place of the other."],
  replacement_not_whole: [409, "The payment that would stay was not taken in full, or some of it went back, is going back or was paid back another way."],
  evidence_differs: [409, "What the provider answered does not match this payment. Nothing was changed."],
  not_conclusive: [409, "The provider was read too long ago. Run this again."],
  not_booked_yet: [409, "The provider reports other amounts than the books have. Run this again shortly."],
  refund_open: [409, "A refund of this payment is still under way, owed or unclear. Wait for it. One that failed is repeated, or closed as not repeated. Say then what was paid outside Stripe, as it was. Nothing is owed and nothing was paid outside only where all of it has gone back in Stripe since. Repay a double payment by a refund in Stripe and return Portava's fee with it, or the Buddy pays that fee. Repay it by bank transfer only where that refund has failed: close it with the amount then, and confirm the transfer."],
  dispute_open: [409, "A dispute about this payment is still open or contradicts itself. Settle it first."],
  money_not_back: [409, "Some of this payment's money has not gone back in Stripe. If the traveller has not been repaid, refund it there and return Portava's fee with it, or the Buddy pays that fee. If it was repaid by bank transfer, do not repay it again. That counts only for a refund that had failed: close that refund with the amount, and confirm the transfer."],
  transfer_not_confirmed: [409, "Some of this payment's money went back by bank transfer, and Finance has not confirmed that transfer yet. Confirm it first, with the bank's reference."],
  payout_not_settled: [409, "This payment is in a payout that may have left. Settle the payout first."],
  replaced_payment_not_returned: [409, "The payment that would be replaced is still in a payout, or not all of its money has gone back."],
  replacement_does_not_match: [409, "The two payments do not pay for the same thing, so one cannot take the place of the other."],
  replacement_already_recorded: [409, "Another replacement of one of these payments is already on record."],
};

const refused = (why: string, extra: Record<string, unknown> = {}): SliceOutcome => {
  const [status, message] = REFUSED[why] ?? [503, "This could not be decided now. Nothing was changed."];
  return refusal(status, why, message, extra);
};

export async function resolveDuplicatePayment(deps: PaymentSliceDeps, finance: DuplicateFinance, req: {
  /** The payment that the decision is about: the one too many, or the one that stays. */
  readonly paymentId: string;
  /** The payment whose place it takes. Null: `paymentId` was one too many. */
  readonly replacesId: string | null;
  /** From the verified token, never from the body. */
  readonly operatorUserId: string;
  readonly reason: unknown;
}): Promise<SliceOutcome> {
  const admitted = await admitOperator(finance, req.operatorUserId, req.reason);
  if (!admitted.ok) return admitted.answer;
  if (!deps.provider.findRefund) return refusal(503, "capability_not_supported", "The payment provider cannot read the refunds of a payment.");
  const unreadable = refusal(503, "degraded_unavailable", "The payment could not be read. Nothing was changed.");
  const goneId = req.replacesId ?? req.paymentId;

  // Twice, because the provider's event may write the payment while the provider is being read.
  for (let attempt = 1; ; attempt++) {
    const found = await finance.load(goneId);
    if (!found.ok) return unreadable;
    if (!found.value || !found.value.intentRef) return refused("not_found");
    if (found.value.provider !== deps.provider.id) return refusal(409, "other_provider", "This payment was made through another payment provider than the one configured.");
    const checkedAt = deps.now().toISOString();
    // No refund carries the key of the payment itself. What is wanted is the charge, read after its refunds.
    const read = await deps.provider.findRefund({ intent: intentHandle({ ...found.value, intentRef: found.value.intentRef }), requestKey: found.value.idempotencyKey, refundRef: null });
    if (read.status !== "ok") return refusal(503, "provider_unavailable", "The payment provider could not be read. Nothing was changed.", { reason: read.reason });
    const { intent, requestIds } = read.value;
    // Money that went back and whose event never came is booked first, as when a refund is settled.
    const booked = await bookIntent(deps, intent, read.value.checkedAt);
    if (booked !== "applied" && booked !== "stale") return refusal(503, "degraded_unavailable", "This payment could not be brought up to date. Nothing was decided.");
    const held = await finance.load(goneId);
    if (!held.ok || !held.value) return unreadable;

    const decided = await finance.resolve({ operatorUserId: req.operatorUserId, paymentId: req.paymentId, replacesId: req.replacesId, reason: admitted.reason, seen: held.value.updatedAt, evidence: {
      provider: deps.provider.id, account: intent.recipientRef, intentRef: intent.intentRef, currency: intent.amount.currency, livemode: intent.livemode,
      capturedMinor: intent.amountCapturedMinor, refundedMinor: intent.amountRefundedMinor, requestIds, checkedAt,
    } });
    // No answer is not a refusal: it may have been written. Running this again finds out.
    if (!decided.ok) return refusal(503, "outcome_unknown", "Whether this was recorded is not known. Run this again to find out.");
    const { refused: why, ...answer } = decided.value;
    if (why === "changed_since" && attempt < 2) continue;
    if (typeof why === "string") return refused(why, answer);
    return outcome(200, answer);
  }
}
