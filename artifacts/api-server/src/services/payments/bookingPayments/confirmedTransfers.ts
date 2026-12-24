/**
 * confirmedTransfers — money that the traveller got by bank transfer because its refund had failed at the bank.
 *
 * Finance closes such a refund with the amount that was paid outside the provider (failedRefunds.ts, migration 4393). That is
 * what somebody entered. It counts as a refund once Finance has confirmed the transfer, with the bank's own reference and the
 * day (owner, 2026-12-22). Until then it settles nothing, no refund sends the money again either, the Buddy is not paid for this
 * payment (owner, 2026-12-22: "Yes, make it wait"), and Finance's report lists it (transfer_not_confirmed). An entry that was
 * wrong is taken back by reopenRefund: the refund is owed again, and can be sent.
 *
 * Confirmed, it counts wherever a refund counts: for Finance's decision about a payment that was one too many, for a lower
 * price, for a rescue, and for the Buddy. The money itself is still on the Buddy's balance at the provider, while Portava paid
 * the traveller. So what a refund would have taken from the Buddy is kept out of payouts, and comes off later ones where it was
 * paid out before (rab_transfer_held). Nothing here collects it from that balance.
 *
 * A transfer can come back, or be confirmed wrongly. Taking the confirmation back is a record of its own, and whatever relied on
 * it is Finance's again.
 *
 * And the provider can report after all that the refund was made. Then that refund counts, the transfer does not, and the traveller
 * may have the money twice. The report lists it (closed_refund_made) until Finance has looked: settleMadeRefund. What they have twice
 * counts as given back already, so a later refund sends only what is missing (owner, 2026-12-23). When the bank turns
 * that refund down once more, the traveller has the money by the transfer: it is not sent again, and the report lists it
 * (failed_refund_had_twice) until Finance has closed the refund with that transfer. When a refund of everything went out smaller
 * because of it, and then that money was returned, the rest is owed (full_refund_incomplete): support refunds it by its amount.
 */
import { outcome, refusal, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import { readOk, type BookingPaymentRecord, type Read, type RefundRecord } from "./model.js";
import { ended } from "./refundAttempts.js";
import { admitOperator, financeRead, isFinanceOperator } from "./refundReconciliation.js";

/** A confirmation that stands. */
export interface ConfirmedTransfer {
  readonly paymentId: string;
  /** The failed refund whose money this was. */
  readonly refundId: string;
  readonly amountMinor: number;
  /** No confirmation: the refund was made after all, and the traveller has this much of it by a transfer as well (rab_had_twice). */
  readonly twice?: boolean;
  /** No confirmation: this refund of everything lacks so much of the payment (rab_refund_short). */
  readonly short?: boolean;
}

export interface ConfirmedTransfers {
  /** Those of all payments of the booking that were not taken back. */
  forBooking(bookingId: string): Promise<Read<readonly ConfirmedTransfer[]>>;
  /** What of this payment is not the Buddy's because of them (rab_transfer_held). */
  keptMinor(paymentId: string): Promise<Read<number>>;
}

/** Those of a booking, or none where their records do not exist yet. */
export const transfersOf = (deps: Pick<PaymentSliceDeps, "transfers">, bookingId: string): Promise<Read<readonly ConfirmedTransfer[]>> =>
  deps.transfers ? deps.transfers.forBooking(bookingId) : Promise.resolve(readOk([]));

/** How much of this payment, or by this refund of it, came back so. */
export const confirmedMinor = (transfers: readonly ConfirmedTransfer[], of: { readonly paymentId: string } | { readonly refundId: string }): number =>
  transfers.reduce((n, t) => n + (!t.twice && !t.short && ("paymentId" in of ? t.paymentId === of.paymentId : t.refundId === of.refundId) ? t.amountMinor : 0), 0);

/** These refunds, each with what the traveller has of it by a transfer as well, and with what it lacks. Every rule in refundAttempts.ts counts both. */
export const withTransfers = (refunds: readonly RefundRecord[], transfers: readonly ConfirmedTransfer[]): readonly RefundRecord[] =>
  !transfers.some((t) => t.twice || t.short) ? refunds : refunds.map((r) => transfers.reduce<RefundRecord>((x, t) => (t.refundId !== r.id ? x : t.twice ? { ...x, hadTwiceMinor: t.amountMinor } : t.short ? { ...x, shortMinor: t.amountMinor } : x), r));

/** The refunds of a payment, read with that. */
export function readRefunds(deps: Pick<PaymentSliceDeps, "store" | "transfers">, payment: Pick<BookingPaymentRecord, "id" | "bookingId">): Promise<Read<readonly RefundRecord[]>> {
  const rows = deps.store.listRefundsForPayment(payment.id);
  return deps.transfers ? attached(deps, payment.bookingId, rows) : rows;
}
async function attached(deps: Pick<PaymentSliceDeps, "transfers">, bookingId: string, reading: Promise<Read<readonly RefundRecord[]>>): Promise<Read<readonly RefundRecord[]>> {
  const rows = await reading;
  if (!rows.ok || !rows.value.some((r) => r.state === "succeeded" || ended(r))) return rows;
  const transfers = await transfersOf(deps, bookingId);
  return transfers.ok ? readOk(withTransfers(rows.value, transfers.value)) : transfers;
}

export interface TransferFinance {
  isOperator(userId: string): Promise<Read<boolean>>;
  confirm(d: { readonly operatorUserId: string; readonly refundId: string; readonly amountMinor: number; readonly currency: string; readonly reference: string; readonly paidOn: string; readonly reason: string; readonly afterDecisionId: string | null }): Promise<Read<Record<string, unknown>>>;
  takeBack(d: { readonly operatorUserId: string; readonly confirmationId: string; readonly reason: string }): Promise<Read<Record<string, unknown>>>;
  reopen(d: { readonly operatorUserId: string; readonly refundId: string; readonly closedBy: string; readonly reason: string }): Promise<Read<Record<string, unknown>>>;
  settleMade(d: { readonly operatorUserId: string; readonly refundId: string; readonly closedBy: string; readonly twiceMinor: number; readonly reference: string | null; readonly reason: string }): Promise<Read<Record<string, unknown>>>;
}

const answerOf = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : { refused: "unreadable_answer" });

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the service-role client, untyped as in supabaseStore.ts
export const supabaseTransferFinance = (sc: any): TransferFinance => ({
  isOperator: (userId) => isFinanceOperator(sc, userId),
  confirm: (d) => financeRead(sc.rpc("rab_confirm_transfer", { p_operator: d.operatorUserId, p_refund: d.refundId, p_amount: d.amountMinor, p_currency: d.currency, p_reference: d.reference, p_paid_on: d.paidOn, p_reason: d.reason, p_after: d.afterDecisionId }), answerOf),
  takeBack: (d) => financeRead(sc.rpc("rab_take_back_transfer", { p_operator: d.operatorUserId, p_confirmation: d.confirmationId, p_reason: d.reason }), answerOf),
  reopen: (d) => financeRead(sc.rpc("rab_reopen_refund", { p_operator: d.operatorUserId, p_refund: d.refundId, p_closed_by: d.closedBy, p_reason: d.reason }), answerOf),
  settleMade: (d) => financeRead(sc.rpc("rab_settle_made_refund", { p_operator: d.operatorUserId, p_refund: d.refundId, p_closed_by: d.closedBy, p_twice: d.twiceMinor, p_reason: d.reason, p_reference: d.reference }), answerOf),
});

const REFUSED: Record<string, readonly [number, string]> = {
  not_a_finance_operator: [403, "Only a Finance operator can do this."],
  own_booking: [403, "This is a booking of your own. Another Finance operator has to do it."],
  invalid_request: [400, "The amount in minor units, its currency, the bank's reference (4 to 140 characters), the day of the transfer and a reason of 5 to 2,000 characters are required."],
  not_found: [404, "There is no such record."],
  nothing_paid_outside: [409, "Nothing was recorded as paid outside Stripe for this refund. Close the failed refund with that amount first."],
  refund_not_failed: [409, "This refund did not fail. What Stripe paid needs no transfer."],
  currency_differs: [409, "The refund is in another currency. A transfer counts only in the currency of the payment."],
  more_than_the_payment: [409, "Refunds, lost disputes and transfers together would be more than this payment was."],
  not_the_last_decision: [409, "This refund was closed or opened by another decision since. Look at it again."],
  transfer_confirmed: [409, "A transfer is confirmed for this refund. Take that confirmation back first, if the money did not arrive."],
  more_than_recorded: [409, "That is more than was recorded as paid outside Stripe for this refund and is not confirmed yet."],
  transfer_already_used: [409, "A transfer with this reference is on record already, for another refund, amount or day. One transfer counts for one refund, so pay each refund with a transfer of its own. If this one paid several, confirm it for one of them: the others stay on the list of what is not confirmed."],
  taken_back_since: [409, "This transfer was confirmed for this refund before, and that was ended since. Nothing was changed. Look at it again: to confirm it once more, name the decision that ended it."],
  not_confirmed_before: [409, "This transfer was not confirmed for this refund before, so no decision can be named for it. Nothing was changed."],
  refund_not_made: [409, "The provider has not reported this refund as made. Confirm the transfer, or open the refund again."],
  more_than_entered: [409, "That is more than was entered as paid outside Stripe for this refund."],
  reference_needed: [409, "Part of that is not on record as a confirmed transfer. Name the bank's reference of the transfer that brought it. Nothing was changed."],
  reference_not_needed: [409, "The traveller has that much twice already by the transfers on record, and the one named is not among them. Nothing was changed."],
  returned_since: [409, "The traveller got this transfer for another refund that was made after all, and returned it, or a part. What they returned pays for no refund. Nothing was changed."],
  already_settled: [409, "This was settled before, with the amount on record. Nothing was changed."],
  day_does_not_fit: [409, "The transfer cannot be from before the refund was asked for, or from a day that has not come."],
};

const refused = (why: string, extra: Record<string, unknown>): SliceOutcome => {
  const [status, message] = REFUSED[why] ?? [503, "This could not be recorded now. Nothing was changed."];
  return refusal(status, why, message, extra);
};
function answered(done: Read<Record<string, unknown>>): SliceOutcome {
  // No answer is not a refusal: it may have been written. Running this again finds out.
  if (!done.ok) return refusal(503, "outcome_unknown", "Whether this was recorded is not known. Run this again to find out.");
  const { refused: why, ...rest } = done.value;
  return typeof why === "string" ? refused(why, rest) : outcome(200, rest);
}

const UUID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
/** The day as the calendar has it, or null: 30 February is none. */
const dayOf = (v: unknown): string | null => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const at = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === v ? v : null;
};

/** Finance confirms the bank transfer that paid the traveller what this failed refund did not, or a part of it. */
export async function confirmTransfer(finance: TransferFinance, req: {
  readonly refundId: string; readonly amountMinor: unknown; readonly currency: unknown; readonly reference: unknown; readonly paidOn: unknown; readonly reason: unknown;
  /** The same transfer was confirmed for this refund before: the decision that ended that, as the operator saw it. */
  readonly afterDecisionId?: unknown;
  /** From the verified token, never from the body. */
  readonly operatorUserId: string;
}): Promise<SliceOutcome> {
  const admitted = await admitOperator(finance, req.operatorUserId, req.reason);
  if (!admitted.ok) return admitted.answer;
  const paidOn = dayOf(req.paidOn);
  if (typeof req.amountMinor !== "number" || !Number.isSafeInteger(req.amountMinor) || req.amountMinor <= 0 || typeof req.currency !== "string" || typeof req.reference !== "string" || paidOn === null) return refused("invalid_request", {});
  const after = req.afterDecisionId ?? null;
  if (after !== null && (typeof after !== "string" || !UUID.test(after))) return refusal(400, "invalid_request", "That is not the id of a decision. Nothing was changed.");
  return answered(await finance.confirm({ operatorUserId: req.operatorUserId, refundId: req.refundId, amountMinor: req.amountMinor, currency: req.currency, reference: req.reference, paidOn, reason: admitted.reason, afterDecisionId: after }));
}

/**
 * The transfer came back, or was confirmed wrongly. `countsFor` names the earlier refunds for which it counts again. When the bank
 * sent it back, nobody has that money: each of them is settled again without it, with its `settledBy` as `closedBy`. One with
 * `failed` has failed again since and cannot be settled: Finance gives it up and opens it again (reconcile-refund.md).
 */
export async function takeBackTransfer(finance: TransferFinance, req: { readonly confirmationId: string; readonly operatorUserId: string; readonly reason: unknown }): Promise<SliceOutcome> {
  const admitted = await admitOperator(finance, req.operatorUserId, req.reason);
  if (!admitted.ok) return admitted.answer;
  return answered(await finance.takeBack({ operatorUserId: req.operatorUserId, confirmationId: req.confirmationId, reason: admitted.reason }));
}

/**
 * Nobody paid the traveller outside Stripe after all: the refund that was closed so is owed again, and can be asked for again.
 * `closedBy` is the decision that closed it, as the operator saw it.
 */
export async function reopenRefund(finance: TransferFinance, req: { readonly refundId: string; readonly closedBy: string; readonly operatorUserId: string; readonly reason: unknown }): Promise<SliceOutcome> {
  const admitted = await admitOperator(finance, req.operatorUserId, req.reason);
  if (!admitted.ok) return admitted.answer;
  return answered(await finance.reopen({ operatorUserId: req.operatorUserId, refundId: req.refundId, closedBy: req.closedBy, reason: admitted.reason }));
}

/**
 * The refund was closed as paid outside Stripe, and Stripe says since that it was made. `twiceMinor` is how much of the entry the
 * traveller got by bank transfer as well, 0 when none of it: Finance looks at the bank statement. It is on record for good, and
 * nothing is asked back by it. `reference` is the bank's, for a transfer that Finance had not confirmed: one transfer counts
 * once, wherever it is on record. When any of that changes, the refund is settled again, with the earlier decision as `closedBy`.
 */
export async function settleMadeRefund(finance: TransferFinance, req: { readonly refundId: string; readonly closedBy: string; readonly twiceMinor: unknown; readonly reference?: unknown; readonly operatorUserId: string; readonly reason: unknown }): Promise<SliceOutcome> {
  const admitted = await admitOperator(finance, req.operatorUserId, req.reason);
  if (!admitted.ok) return admitted.answer;
  if (typeof req.twiceMinor !== "number" || !Number.isSafeInteger(req.twiceMinor) || req.twiceMinor < 0 || (req.reference != null && typeof req.reference !== "string")) return refused("invalid_request", {});
  return answered(await finance.settleMade({ operatorUserId: req.operatorUserId, refundId: req.refundId, closedBy: req.closedBy, twiceMinor: req.twiceMinor, reference: (req.reference as string | null | undefined) ?? null, reason: admitted.reason }));
}
