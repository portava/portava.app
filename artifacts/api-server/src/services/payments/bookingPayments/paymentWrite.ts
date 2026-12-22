/**
 * A change to a charge's money or disputes, and everything it owes the journal, worked out and written as one (4393).
 *
 * The postings are the difference between the books as they are, which the payment row states, and the books as they
 * should be after the change. The row is therefore compared and written in the transaction that books them. When the two
 * were apart, a row that was not written, or two events at once, booked the same difference twice.
 */
import type { SettlementDetails } from "../PaymentProvider.js";
import { heldDispute, type DisputeEvidence } from "./disputeEvidence.js";
import { stampAfter, type PaymentSliceDeps } from "./deps.js";
import { planChargebackPosting, planPaymentPostings, planProviderFeePosting, type LedgerPosting, type PreparedPosting } from "./ledgerPostings.js";
import { lossShare, lostMinor, providerFeeMinor, type LossShare } from "./lossShare.js";
import { writeFail, type BookingPaymentRecord, type PaymentMoneyPatch, type Write } from "./model.js";

/** What the provider says has moved on one charge. */
export interface ChargeCounters {
  readonly amountCapturedMinor: number;
  readonly amountRefundedMinor: number;
  readonly platformFeeCollectedMinor: number;
  readonly platformFeeRefundedMinor: number;
  readonly settlement: SettlementDetails | null;
}

export function lossShareOf(payment: Pick<BookingPaymentRecord, "amount" | "refundAllocation">, c: ChargeCounters, evidence: DisputeEvidence): LossShare {
  const reviewed = payment.refundAllocation;
  return lossShare({
    capturedMinor: c.amountCapturedMinor, refundedMinor: c.amountRefundedMinor,
    feeCollectedMinor: c.platformFeeCollectedMinor, feeRefundedMinor: c.platformFeeRefundedMinor,
    providerFeeMinor: providerFeeMinor(c.settlement, payment.amount.currency),
    approvedFeeMinor: reviewed ? reviewed.taxCreditMinor + reviewed.commissionCreditMinor : null, reviewedRefundMinor: reviewed?.refundMinor ?? null,
    lostMinor: lostMinor(evidence),
  });
}

const counters = (c: ChargeCounters, evidence: DisputeEvidence, lossAdjustmentMinor: number) => ({
  capturedMinor: c.amountCapturedMinor, refundedMinor: c.amountRefundedMinor,
  feeCollectedMinor: c.platformFeeCollectedMinor, feeRefundedMinor: c.platformFeeRefundedMinor,
  lostMinor: lostMinor(evidence), lossAdjustmentMinor,
});

/**
 * Taking `payment` from what it holds, with the disputes in `before`, to `next` and `after`. The order is the journal's:
 * money that comes in first, then a loss, which may take what is payable below zero (3822), then what Portava bears.
 * `capturedAt`: when the provider took the money, if it says so. Everything else is timed by `occurredAt`.
 */
export function planChange(payment: BookingPaymentRecord, before: DisputeEvidence, after: DisputeEvidence, next: ChargeCounters, occurredAt: string, capturedAt?: string): { readonly lossAdjustmentMinor: number; readonly postings: readonly LedgerPosting[] } {
  const currency = payment.amount.currency, { adjustmentMinor } = lossShareOf(payment, next, after);
  const moved = planPaymentPostings(payment, counters(payment, before, payment.lossAdjustmentMinor ?? 0), counters(next, after, adjustmentMinor), occurredAt, capturedAt);
  const fee = planProviderFeePosting(payment, providerFeeMinor(payment.settlement, currency), providerFeeMinor(next.settlement, currency), occurredAt);
  // Keyed by the dispute and timed by the provider's own report of the loss, so it is the same posting however often it is
  // planned. A dispute that was closed before may have been booked and taken back: its loss now is another booking.
  const lost = Object.entries(after).flatMap(([ref, { accepted }]) => {
    const was = heldDispute(before, ref)?.accepted ?? null;
    if (accepted?.state !== "lost" || accepted.amountMinor <= 0 || (was?.state === "lost" && was.amountMinor === accepted.amountMinor)) return [];
    return [planChargebackPosting(payment, ref, accepted.amountMinor, accepted.updatedAt, was?.state === "won" || was?.state === "lost" ? payment.updatedAt : null)];
  });
  return {
    lossAdjustmentMinor: adjustmentMinor,
    postings: [...moved.filter((p) => p.kind === "capture"), ...(fee ? [fee] : []), ...lost, ...moved.filter((p) => p.kind !== "capture")],
  };
}

/** Made ready for the journal, or why not. Accounts may be opened by this; nothing is booked. */
export async function preparePostings(deps: PaymentSliceDeps, postings: readonly LedgerPosting[]): Promise<{ readonly ok: true; readonly ready: readonly PreparedPosting[] } | { readonly ok: false; readonly detail: string }> {
  const ready: PreparedPosting[] = [];
  for (const p of postings) {
    if (!deps.ledger.prepare) return { ok: false, detail: "ledger_unavailable: this journal takes no posting together with its payment" };
    const r = await deps.ledger.prepare(p);
    if (!r.ok) return { ok: false, detail: `${r.reason}: ${r.detail}` };
    ready.push(r.posting);
  }
  return { ok: true, ready };
}

/** Write the change if the payment is still as it was read. */
export async function writeChange(deps: PaymentSliceDeps, payment: BookingPaymentRecord, patch: Omit<PaymentMoneyPatch, "updatedAt">, postings: readonly LedgerPosting[]): Promise<Write & { readonly updatedAt: string }> {
  const updatedAt = stampAfter(payment.updatedAt, deps.now());
  const prepared = await preparePostings(deps, postings);
  const w = prepared.ok ? await deps.store.commitPayment(payment.id, payment, { ...patch, updatedAt }, prepared.ready) : writeFail(prepared.detail);
  return { ...w, updatedAt };
}

/** One key per charge for every return of its fee, whatever the reason: the provider then never takes two for one total. */
export const feeReturnKey = (paymentId: string): string => `rab-fee:${paymentId}`;
