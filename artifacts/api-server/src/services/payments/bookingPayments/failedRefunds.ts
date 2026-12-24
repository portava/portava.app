/**
 * What becomes of a refund that failed after it was decided (owner, 2026-12-18: "Keep pending or ambiguous refunds blocked
 * until conclusively resolved"; migration 4393).
 *
 * A bank can turn a refund down days after the provider took it. The money comes back to the Buddy's balance, and the
 * traveller is still owed it. It is held there and kept out of payouts until one of two things is done:
 *
 *   ASK AGAIN. The decision stands, so any administrator may, as for any refund, except on a booking of their own. It is sent once, under a key of its own,
 *   also when the charge's payout has left, as long as the money that came back is still there.
 *   GIVE IT UP. The traveller was paid some other way, or is owed nothing. Only a Finance operator decides that, with a
 *   reason, the amount they were shown, and how much of it the traveller was paid outside the provider: no later refund of
 *   the charge sends that much. It is one row in rab_finance_decisions, and the Buddy has the money again. Where Finance
 *   confirms such transfers (confirmedTransfers.ts), the Buddy's money waits until it has confirmed this one.
 *
 * The refund of a reviewed settlement cannot be given up while that settlement is open: only money that goes back on the
 * charge settles it. It is asked for again, or made by hand at the provider.
 */
import { outcome, refusal, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import type { Read } from "./model.js";
import { admitOperator, financeRead, isFinanceOperator, type RefundFinance } from "./refundReconciliation.js";
import { repeatRefund } from "./refunds.js";

/** Owner, 2026-12-22: "Block administrators from refunding their own bookings". */
export const OWN_BOOKING = refusal(403, "own_booking", "This is a booking of your own. Another administrator has to refund it. Nothing was refunded.");
const NOT_FOUND = refusal(404, "not_found", "Refund not found.");
const UNREADABLE = refusal(503, "degraded_unavailable", "The refund could not be read. Nothing was changed.");

export async function repeatFailedRefund(deps: PaymentSliceDeps, finance: Pick<RefundFinance, "load">, refundId: string, own: ReadonlySet<string>): Promise<SliceOutcome> {
  const held = await finance.load(refundId);
  if (!held.ok) return UNREADABLE;
  if (!held.value) return NOT_FOUND;
  const { refund, payment } = held.value;
  if (own.has(payment.bookingId.toLowerCase())) return OWN_BOOKING;
  if (refund.provider !== deps.provider.id || payment.provider !== deps.provider.id) return refusal(409, "other_provider", "This refund was made through another payment provider than the one configured.");
  return repeatRefund(deps, payment, refund);
}

export interface FailedRefundFinance {
  isOperator(userId: string): Promise<Read<boolean>>;
  giveUp(d: { readonly operatorUserId: string; readonly refundId: string; readonly amountMinor: number; readonly paidOutsideMinor: number; readonly reason: string; readonly afterDecisionId: string | null }): Promise<Read<Record<string, unknown>>>;
}

export const supabaseFailedRefundFinance = (sc: any): FailedRefundFinance => ({
  isOperator: (userId) => isFinanceOperator(sc, userId),
  giveUp: (d) => financeRead(sc.rpc("rab_close_failed_refund", { p_operator: d.operatorUserId, p_refund: d.refundId, p_amount: d.amountMinor, p_outside: d.paidOutsideMinor, p_reason: d.reason, p_after: d.afterDecisionId }),
    (v) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : { refused: "unreadable_answer" })),
});

const REFUSED: Record<string, readonly [number, string]> = {
  not_a_finance_operator: [403, "Only a Finance operator can do this."],
  invalid_request: [400, "Three things are required: the amount that is still owed, how much of it the traveller was paid outside the payment provider (0 when nothing was), both in minor units, and a reason of 5 to 2,000 characters."],
  refund_not_failed: [409, "This refund has not failed. Nothing was changed."],
  asked_again_since: [409, "This refund was asked for again since. Look at the later attempt. Nothing was changed."],
  already_given_up: [409, "This refund was given up before, with the amounts on record. Nothing was changed. When it is listed again, name that decision to give it up once more. When an amount is wrong, support decides a new refund for what the traveller should still get."],
  opened_again: [409, "This refund was given up before, and Finance opened it again since. Nothing was changed. Look at it again: to give it up once more, name the decision that opened it."],
  not_given_up_before: [409, "This refund was never given up, so no decision can be named for it. Nothing was changed."],
  had_twice: [409, "The traveller has this money by a bank transfer that arrived. Close the refund with at least that much as paid outside the payment provider. If the money came back since, open the refund again after that. Nothing was changed."],
  settlement_open: [409, "This refund carries out a reviewed settlement that is still open, and only money that goes back on the charge settles it. Ask for the refund again, or make it by hand at the payment provider. Nothing was changed."],
  amount_differs: [409, "That is not what is still owed for this refund. Look at it again. Nothing was changed."],
};

export async function giveUpFailedRefund(finance: FailedRefundFinance, req: { readonly refundId: string; readonly operatorUserId: string; readonly amountMinor: unknown; readonly paidOutsideMinor: unknown; readonly reason: unknown; readonly afterDecisionId?: unknown }): Promise<SliceOutcome> {
  const admitted = await admitOperator(finance, req.operatorUserId, req.reason);
  if (!admitted.ok) return admitted.answer;
  const no = (why: string, extra: Record<string, unknown> = {}) => {
    const [status, message] = REFUSED[why] ?? [503, "This could not be done now. Nothing was changed."];
    return refusal(status, why, message, extra);
  };
  const minor = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  if (!minor(req.amountMinor) || !minor(req.paidOutsideMinor) || req.paidOutsideMinor > req.amountMinor) return no("invalid_request");
  const after = req.afterDecisionId ?? null;
  if (after !== null && (typeof after !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(after))) return refusal(400, "invalid_request", "That is not the id of a decision. Nothing was changed.");
  const done = await finance.giveUp({ operatorUserId: req.operatorUserId, refundId: req.refundId, amountMinor: req.amountMinor, paidOutsideMinor: req.paidOutsideMinor, reason: admitted.reason, afterDecisionId: after });
  if (!done.ok) return refusal(503, "outcome_unknown", "Whether this was recorded is not known. Run this again to find out.");
  const { refused, ...rest } = done.value;
  if (refused === "not_found") return NOT_FOUND;
  return typeof refused === "string" ? no(refused, rest) : outcome(200, rest);
}
