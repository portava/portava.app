/**
 * Who bears a lost dispute (owner, 2026-12-18; migration 4393).
 *
 *   "Buddies are liable only for their proportional earnings from a lost dispute, capped at what they earned.
 *    Portava absorbs its commission share."
 *
 * The provider takes the whole disputed amount from the Buddy's balance. The journal books that as it happened, and
 * what Portava bears is booked back to the Buddy: first by the fee Portava returns at the provider, and for whatever
 * that does not cover by an adjustment. `adjustmentMinor` is that second part. It is stored on the payment
 * (`loss_adjustment_minor`) in the same transaction as its posting, and everything that reads a charge adds the stored
 * figure. Nothing else works the share out again, except rab_loss_share() in 4393, which finds rows that differ
 * from it and checks what Finance settles.
 *
 * EARNED is what the Buddy has from the charge before the dispute: captured, less Portava's fee, less refunds (with the
 * fee that went back for them), less the provider's processing fee where the Buddy pays it. The Buddy's share is the
 * part of that which the loss takes of what was left on the charge. It is worked out once, on all the charge's losses
 * together, and rounded down, so the odd minor unit is Portava's and two partial losses cost what one whole loss does.
 */
import type { SettlementDetails } from "../PaymentProvider.js";
import type { DisputeEvidence } from "./disputeEvidence.js";
import type { BookingPaymentRecord } from "./model.js";

/** floor(a × b / c) in integers, sign-preserving toward zero; 0 when c is 0. */
export function share(a: number, b: number, c: number): number {
  if (c === 0) return 0;
  return Number((BigInt(a) * BigInt(b)) / BigInt(c));
}

/**
 * What was decided to return of the fee, as far as it goes for this much refunded. A review is one decision. Agreed price
 * changes are several, each with a refund of its own, and they count in their order as far as the refunds reach: one that is
 * owed and not made returns no fee yet. Nulls where nothing was decided: then the fee goes back in proportion.
 */
export function agreedFee(a: BookingPaymentRecord["refundAllocation"], refundedMinor: number): Pick<ChargeFigures, "approvedFeeMinor"> & { readonly reviewedRefundMinor: number | null } {
  if (!a) return { approvedFeeMinor: null, reviewedRefundMinor: null };
  if (!a.parts) return { approvedFeeMinor: a.taxCreditMinor + a.commissionCreditMinor, reviewedRefundMinor: a.refundMinor ?? null };
  let fee = 0, refund = 0;
  for (const p of a.parts) {
    if (refund + p.refundMinor > refundedMinor) break;
    refund += p.refundMinor; fee += p.taxCreditMinor + p.commissionCreditMinor;
  }
  return refund > 0 ? { approvedFeeMinor: fee, reviewedRefundMinor: refund } : { approvedFeeMinor: null, reviewedRefundMinor: null };
}

export interface ChargeFigures {
  readonly capturedMinor: number;
  readonly refundedMinor: number;
  readonly feeCollectedMinor: number;
  readonly feeRefundedMinor: number;
  /** The provider's processing fee, where the Buddy pays it. */
  readonly providerFeeMinor: number;
  /** The fee a reviewed settlement gives back for the refund; null when none was reviewed. */
  readonly approvedFeeMinor: number | null;
  /** What that review decided to refund, where it is known. Anything refunded beyond it takes its ordinary part of the fee. */
  readonly reviewedRefundMinor?: number | null;
  /** Every loss accepted on this charge. */
  readonly lostMinor: number;
}

export interface LossShare {
  readonly buddyMinor: number;
  readonly platformMinor: number;
  /** The fee that has to be back at the provider in all, for refunds and losses together. */
  readonly feeTargetMinor: number;
  /** What Portava bears and no returned fee covers yet. */
  readonly adjustmentMinor: number;
}

/** The provider's processing fee, where the Buddy pays it in the currency of the charge. */
export function providerFeeMinor(settlement: SettlementDetails | null, currency: string): number {
  const fee = settlement?.providerFee;
  return fee && fee.paidBy === "recipient" && fee.amount.currency === currency ? fee.amount.amountMinor : 0;
}

/** The part of the fee that goes back for what was refunded. The rest of a returned fee is Portava's share of a loss. */
export function refundFeeMinor(f: Pick<ChargeFigures, "capturedMinor" | "refundedMinor" | "feeCollectedMinor" | "approvedFeeMinor">): number {
  if (f.refundedMinor <= 0) return 0;
  if (f.refundedMinor >= f.capturedMinor) return f.feeCollectedMinor;
  return f.approvedFeeMinor !== null ? Math.min(f.approvedFeeMinor, f.feeCollectedMinor) : share(f.feeCollectedMinor, f.refundedMinor, f.capturedMinor);
}

/**
 * The same for every refund of the charge: the approved fee, and the ordinary part of what was refunded beyond the review.
 * And more than that part where the Buddy would otherwise lose more than the charge earned them: Portava bears the rest.
 */
export function refundFeeInAllMinor(f: Omit<ChargeFigures, "feeRefundedMinor" | "providerFeeMinor" | "lostMinor">): number {
  if (f.approvedFeeMinor === null || f.reviewedRefundMinor == null || f.refundedMinor <= 0 || f.refundedMinor >= f.capturedMinor) return refundFeeMinor(f);
  const beyond = f.refundedMinor - f.reviewedRefundMinor;
  if (beyond <= 0) return Math.min(f.feeCollectedMinor, f.approvedFeeMinor);
  return Math.min(f.feeCollectedMinor, Math.max(f.approvedFeeMinor + share(f.feeCollectedMinor, beyond, f.capturedMinor), f.refundedMinor - f.capturedMinor + f.feeCollectedMinor));
}

export function lossShare(f: ChargeFigures): LossShare {
  const refundFee = refundFeeInAllMinor(f);
  if (f.lostMinor <= 0) return { buddyMinor: 0, platformMinor: 0, feeTargetMinor: refundFee, adjustmentMinor: 0 };
  const left = Math.max(0, f.capturedMinor - f.refundedMinor);
  const earned = Math.max(0, f.capturedMinor - f.feeCollectedMinor - f.refundedMinor + Math.min(f.feeRefundedMinor, refundFee) - f.providerFeeMinor);
  const buddyMinor = share(earned, Math.min(f.lostMinor, left), left);
  const platformMinor = f.lostMinor - buddyMinor;
  // While a refund's own fee is missing the Buddy has earned less, and Portava's share stands higher by part of that fee.
  // The total to give back counts the refund's fee as back, or the same money would go back twice.
  const owedMinor = f.lostMinor - share(Math.max(0, f.capturedMinor - f.feeCollectedMinor - f.refundedMinor + refundFee - f.providerFeeMinor), Math.min(f.lostMinor, left), left);
  return {
    buddyMinor,
    platformMinor,
    feeTargetMinor: Math.min(f.feeCollectedMinor, refundFee + owedMinor),
    adjustmentMinor: Math.max(0, platformMinor - Math.max(0, f.feeRefundedMinor - refundFee)),
  };
}

/** Every loss accepted on a charge. Evidence in another currency than the charge is never accepted (disputeEvidence.ts). */
export function lostMinor(evidence: DisputeEvidence): number {
  return Object.values(evidence).reduce((n, { accepted }) => n + (accepted?.state === "lost" ? accepted.amountMinor : 0), 0);
}

/**
 * What an unsettled dispute holds back of `netMinor`, the net left on its charge after every accepted loss (owner,
 * 2026-12-18: "Hold only the disputed amount. Do not freeze unrelated earnings."). An open dispute holds its full
 * amount. Reports that contradict each other hold the larger one, less what is already deducted as lost. This is what is
 * held of the charge itself, so never more than it has left. Where the amount cannot be known, that whole charge is held.
 * The provider takes the whole disputed amount at once, also when it is more than the charge earned: that rest comes off
 * the Buddy's payout balance until the dispute is closed (`beyond_minor` of rab_charge_position, 4393).
 */
export function heldMinor(evidence: DisputeEvidence, currency: string, netMinor: number): number {
  const room = Math.max(0, netMinor);
  let held = 0;
  for (const { accepted, reconcile } of Object.values(evidence)) {
    if ((accepted ?? reconcile)?.currency !== currency || (reconcile && (reconcile.currency !== currency || reconcile.reason === "state_moved" || reconcile.reason === "unreadable"))) return room;
    const open = accepted && (reconcile || accepted.state === "needs_response" || accepted.state === "under_review") ? accepted.amountMinor : 0;
    const deducted = accepted?.state === "lost" ? accepted.amountMinor : 0;
    held += Math.max(0, Math.max(open, reconcile?.amountMinor ?? 0) - deducted);
  }
  return Math.min(held, room);
}
