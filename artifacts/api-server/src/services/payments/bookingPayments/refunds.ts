/**
 * refunds — the owner's refund rules (2026-10-04, "Refunds"), as a decision
 * function and an executor on the PaymentProvider contract.
 *
 *   "Refund in full when the provider cancels, the service is unavailable, or a
 *    safety issue is upheld. Give a full refund for cancellations before service
 *    begins; handle cancellations after it begins through support and
 *    applicable local rules. Don't promise that fees or deposits are
 *    non-refundable."
 *
 * Rules, as implemented:
 *   provider_cancelled        the BUDDY (the service provider) or an admin, or the TRAVELLER of a recorded one (notForTheTraveller) → full
 *   service_unavailable       an admin                                       → full
 *   safety_issue_upheld       an admin (a safety report was upheld)          → full
 *   cancelled_before_service  the TRAVELLER, strictly before the start time  → full
 *                             (an unknown start time is not "before": support). For a cancelled booking its cancellation counts
 *   support_decision          an admin, after the service began, with an
 *                             explicit amount — local rules are support's
 *   price_reduced             no person: the booking's price went down by agreement, and the difference is on record
 *                             (changeRefunds.ts). Exactly that amount, once for each change
 * Every refund returns the platform's fee IN PROPORTION (`refundPlatformFee:
 * true`): nothing here makes a fee non-refundable. There is no deposit.
 *
 * The one exception is a refund that carries out a Finance review (4317) or an
 * agreed price change: it returns the fee that was worked out for it. A provider's proportion is taken over
 * the whole charge, and a named tip carries no fee, so the two differ. The
 * stated fee is a second call (`returnPlatformFee`). Where the provider cannot
 * make it, or it is not confirmed, the difference stays on the books and the
 * settlement stays in `finance_reconciliation`, which also holds the payout;
 * nothing is taken from a payout or written off for it.
 *
 * Money that was never captured is not "refunded": an open payment is
 * CANCELED with the provider instead, and nothing moves. A booking can have
 * several attempts. All of them are ended before anyone is told that a payment
 * was cancelled, and a full refund covers every one that took money, also when
 * it was captured after the request was first answered. The money of a
 * refund is booked when the provider's signed event reports it, or when the
 * rest of Portava's fee is returned for it, from the intent's refunded counter
 * (webhookProcessor.ts).
 */
import type { CancelReason, RefundReason, UnavailableReason } from "../PaymentProvider.js";
import { outcome, refusal, stampAfter, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import { readRefunds } from "./confirmedTransfers.js";
import { agreedFee, refundFeeInAllMinor, refundFeeMinor } from "./lossShare.js";
import type { BookingForPayment, BookingPaymentRecord, BookingPaymentState, RefundCasKey, RefundRecord } from "./model.js";
import { endBookingAttempts, endOpenAttempts, mayStillBeTaken } from "./openAttempts.js";
import { payoutMayHaveLeft } from "./payouts.js";
import { attemptOf, CLOCKS_MS, ended, fullRefundGivenUp, givenUp, heldForOutsideMinor, lastAttempts, othersSince, overtaken, refundDecidedMinor, standsInPlace, undecidedFailures } from "./refundAttempts.js";
import { returnRefundFee } from "./webhookProcessor.js";

export type RefundTrigger = "provider_cancelled" | "service_unavailable" | "safety_issue_upheld" | "cancelled_before_service" | "support_decision" | "price_reduced";
/** What a person may ask for. `price_reduced` is not one of them: only changeRefunds.ts asks for it, from an adjustment on record. */
export const REFUND_TRIGGERS: readonly RefundTrigger[] = ["provider_cancelled", "service_unavailable", "safety_issue_upheld", "cancelled_before_service", "support_decision"];

export type RefundActorRole = "traveler" | "buddy" | "admin";

export type RefundDecision =
  | { readonly ok: true; readonly amount: "full" | number; readonly reason: RefundReason; readonly refundPlatformFee: true }
  | { readonly ok: false; readonly httpStatus: number; readonly error: string; readonly message: string };

export const REFUNDABLE_STATES: readonly BookingPaymentState[] = ["succeeded", "partially_refunded"];

/**
 * Who may trigger what, and for how much. Pure: no I/O, no clock of its own.
 */
export function decideRefund(input: {
  readonly trigger: RefundTrigger;
  readonly role: RefundActorRole;
  readonly booking: Pick<BookingForPayment, "startsAt" | "cancelledAt"> & { readonly status?: string };
  readonly payment: Pick<BookingPaymentRecord, "amountCapturedMinor" | "amountRefundedMinor">;
  readonly now: Date;
  /** support_decision only: the amount support decided, minor units. */
  readonly amountMinor?: number;
}): RefundDecision {
  const deny = (httpStatus: number, error: string, message: string): RefundDecision => ({ ok: false, httpStatus, error, message });
  const refundable = input.payment.amountCapturedMinor - input.payment.amountRefundedMinor;
  if (refundable <= 0) return deny(409, "nothing_to_refund", "Everything paid for this booking has already been refunded.");

  switch (input.trigger) {
    case "provider_cancelled":
      { const no = input.role === "traveler" ? notForTheTraveller(input.booking) : null; if (no) return { ok: false, ...no }; }
      return { ok: true, amount: "full", reason: "provider_cancelled", refundPlatformFee: true };
    case "service_unavailable":
    case "safety_issue_upheld":
      if (input.role !== "admin") return deny(403, "forbidden", "Only support can issue this refund.");
      return { ok: true, amount: "full", reason: input.trigger, refundPlatformFee: true };
    case "cancelled_before_service": {
      if (input.role !== "traveler" && input.role !== "admin") return deny(403, "forbidden", "Only the traveller can cancel their booking for a refund.");
      const startMs = input.booking.startsAt ? Date.parse(input.booking.startsAt) : NaN;
      if (!Number.isFinite(startMs)) {
        return deny(409, "contact_support", "We can't confirm this booking hasn't started, so this refund goes through support.");
      }
      if (input.now.getTime() >= startMs && !(Date.parse(input.booking.cancelledAt ?? "") < startMs)) { // a capture can be recorded, or the refund asked for, long after a cancellation that was in time
        return deny(409, "service_already_started", "This booking has already started. Refunds after the start are handled by support.");
      }
      return { ok: true, amount: "full", reason: "cancelled_before_service", refundPlatformFee: true };
    }
    case "price_reduced":
    case "support_decision": {
      if (input.role !== "admin") return deny(403, "forbidden", "Only support can decide this refund.");
      const a = input.amountMinor;
      if (typeof a !== "number" || !Number.isSafeInteger(a) || a <= 0) return deny(400, "invalid_payload", "A support refund needs a positive amount in minor units.");
      if (a > refundable) return deny(422, "amount_exceeds_refundable", "That is more than remains refundable on this payment.");
      return { ok: true, amount: a === refundable ? "full" : a, reason: input.trigger, refundPlatformFee: true };
    }
  }
}

const CANCEL_REASON: Record<RefundTrigger, CancelReason> = {
  provider_cancelled: "requested_by_recipient",
  service_unavailable: "service_unavailable",
  safety_issue_upheld: "safety",
  cancelled_before_service: "requested_by_payer",
  support_decision: "requested_by_payer",
  price_reduced: "requested_by_payer",
};
/** These are for an amount and one charge. All others are for everything that the booking took. */
const forAnAmount = (trigger: RefundTrigger): boolean => trigger === "support_decision" || trigger === "price_reduced";

/**
 * The fee Finance approved to give back on this charge, or null when no review stands on it. Read from the immutable
 * decision, so a repeated request asks for the same total whatever has been booked in between. With the key of an agreed
 * price change, the total up to that change, and `pricesMinor`: what the prices up to it give back.
 */
async function approvedFee(deps: PaymentSliceDeps, payment: BookingPaymentRecord, key?: string): Promise<{ readonly ok: true; readonly value: number | null; readonly pricesMinor: number | null } | { readonly ok: false }> {
  const p = await deps.store.findPaymentByIntent(payment.provider, payment.intentRef ?? "");
  if (!p.ok || !p.value) return { ok: false };
  const a = p.value.refundAllocation, upTo = a?.parts && key !== undefined ? a.parts.findIndex((x) => x.request === attemptOf(key).request) : -1;
  const pricesMinor = upTo < 0 ? null : a!.parts!.slice(0, upTo + 1).reduce((n, x) => n + x.refundMinor, 0);
  return { ok: true, value: agreedFee(a, pricesMinor ?? Infinity).approvedFeeMinor, pricesMinor };
}

const canReturnExactFee = (deps: PaymentSliceDeps): boolean => deps.provider.capabilities().exactPlatformFeeReturn;

/**
 * May the provider return its own proportion with the refund? A fee that went back cannot be taken again, so only when
 * the largest rounding of that proportion, on top of what has already gone back, stays within the approved total. The
 * rest follows as a stated amount. Otherwise the refund returns no fee and all of it follows.
 */
function proportionFits(p: BookingPaymentRecord, amount: "full" | number, approved: number): boolean {
  if (amount === "full") return true; // everything goes back, so the approved total is the whole fee
  const whole = BigInt(p.amountCapturedMinor);
  const most = (BigInt(p.platformFeeCollectedMinor) * BigInt(amount) + whole - 1n) / whole;
  return BigInt(p.platformFeeRefundedMinor) + most <= BigInt(approved);
}

/**
 * Does the provider return its proportion of the fee with a refund after one that FAILED? The failed one may have
 * returned it already, and a fee that went back does not come again with the money. So only while the fee that is back,
 * with this proportion, is no more than what is due for everything refunded by then. `decidedMinor` is all that was
 * decided to go back: the provider's own total may still count the failed one.
 */
function feeStillDue(p: BookingPaymentRecord, amount: "full" | number, decidedMinor: number): boolean {
  if (amount === "full") return p.platformFeeRefundedMinor < p.platformFeeCollectedMinor;
  const dueFor = (refundedMinor: number) => refundFeeMinor({ capturedMinor: p.amountCapturedMinor, refundedMinor, feeCollectedMinor: p.platformFeeCollectedMinor, approvedFeeMinor: null });
  return p.platformFeeRefundedMinor + dueFor(amount) <= dueFor(Math.min(p.amountRefundedMinor + amount, decidedMinor));
}

/**
 * Whether a refund recorded now lets the provider return its proportion of the fee. Where the charge had one before, the
 * provider says what is back by now: it may have failed with its fee returned, and the report of that can be late. Not
 * when the provider cannot say: what is due then follows the refund as one total (webhookProcessor.ts, returnRefundFee).
 */
async function returnsFee(deps: PaymentSliceDeps, payment: BookingPaymentRecord, key: string, asked: "full" | number, approved: number | null, refunds: readonly RefundRecord[]): Promise<boolean> {
  if (approved !== null && !canReturnExactFee(deps)) return true;
  let p = payment;
  const failed = refunds.some(ended);
  if (failed || (approved === null && (refunds.length > 0 || payment.amountRefundedMinor + payment.platformFeeRefundedMinor > 0))) {
    const now = await deps.provider.getPaymentIntent({ intentRef: payment.intentRef as string, chargeModel: payment.chargeModel, recipientRef: payment.recipientRef });
    if (now.status !== "ok") return false;
    p = { ...payment, amountRefundedMinor: now.value.amountRefundedMinor, platformFeeRefundedMinor: now.value.platformFeeRefundedMinor };
  }
  // More of it back than is due for the money that is: a refund failed, ours or one by hand, and its fee stayed with the
  // Buddy. Unless a review agreed to return more.
  if (!failed && approved === null) {
    const due = refundFeeMinor({ capturedMinor: p.amountCapturedMinor, refundedMinor: p.amountRefundedMinor, feeCollectedMinor: p.platformFeeCollectedMinor, approvedFeeMinor: null });
    if (p.platformFeeRefundedMinor <= due) return true;
    const agreed = await approvedFee(deps, payment);
    if (!agreed.ok) return false;
    if (agreed.value !== null) return true;
  }
  const amount = asked === p.amountCapturedMinor - p.amountRefundedMinor ? "full" : asked;
  if (approved !== null) {
    const a = await approvedFee(deps, payment, key);
    if (!a.ok) return false;
    // Money that went back for something else had its ordinary part of the fee: that is not in the way of a price change.
    return proportionFits(p, amount, a.pricesMinor === null || amount === "full" ? approved : refundFeeInAllMinor({ capturedMinor: p.amountCapturedMinor, refundedMinor: p.amountRefundedMinor + amount, feeCollectedMinor: p.platformFeeCollectedMinor,
      approvedFeeMinor: approved, reviewedRefundMinor: a.pricesMinor }));
  }
  const { request } = attemptOf(key), others = refunds.filter((r) => attemptOf(r.idempotencyKey).request !== request);
  return feeStillDue(p, amount, refundDecidedMinor(p, others) + (amount === "full" ? 0 : amount));
}
/** One that failed is given up by Finance. One that was refused is over as it is. */
const thenAnew = (rows: readonly RefundRecord[], request: string): string =>
  `${lastAttempts(rows).some((r) => ended(r) && attemptOf(r.idempotencyKey).request === request) ? "Finance can give this refund up, and what" : "What"} is still owed is then asked for as a new refund.`;

/**
 * Was money given back by hand since this request was first asked for? It may have been given in its place, so the request
 * is not asked again: Finance gives it up, and what is still owed is asked for as a new one. The provider says, because its
 * total alone cannot tell such a refund from a failed one that it still counts.
 */
async function refundedByHand(deps: PaymentSliceDeps, payment: BookingPaymentRecord, rows: readonly RefundRecord[], request: string): Promise<SliceOutcome | null> {
  const first = rows.find((r) => r.idempotencyKey === request);
  if (!first || !deps.provider.findRefund) return null;
  const read = await deps.provider.findRefund({ intent: { intentRef: payment.intentRef as string, chargeModel: payment.chargeModel, recipientRef: payment.recipientRef }, requestKey: request, refundRef: null });
  if (read.status !== "ok" || !read.value.complete) return refusal(503, "provider_unavailable", "The payment provider's refunds for this charge could not be read. Nothing was refunded. Please try again.");
  const since = Math.floor(Date.parse(first.createdAt) / 1000) * 1000 - CLOCKS_MS;
  const byHand = read.value.seen.some((r) => r.requestKey === null && !ended(r) && Date.parse(r.createdAt) >= since && !rows.some((x) => x.refundRef === r.refundRef));
  return byHand ? refusal(409, "refunded_by_hand", `Money went back on this charge by hand since this refund was first asked for, and may have been given in its place. Nothing was refunded. ${thenAnew(rows, request)} When the Buddy has been paid for this booking already, give the rest back by hand first.`) : null;
}

/** Is this request for everything that is left? One that support decided is for an amount, also where an older server recorded it as `full`. */
const forEverything = (request: string): boolean => request.endsWith(":full") && !request.endsWith(":support_decision:full");

/**
 * Does another refund of this charge stand that may be the same decision as this one (refundAttempts.ts, standsInPlace)?
 * Both would then reach the traveller. A refund of everything is bounded by what is left instead. This is asked when a
 * request comes in, and once more on the rows as they are when it is sent (recheck).
 */
function refundedAnew(rows: readonly RefundRecord[], key: string): SliceOutcome | null {
  const other = forEverything(attemptOf(key).request) ? undefined : standsInPlace(rows, key);
  return other ? refusal(409, "refunded_anew", `Another refund of this charge may have been made in place of this one, or this one in place of that. One of them was asked for after the other had failed or been refused, and the other refund stands. Nothing was refunded. ${thenAnew(rows, attemptOf(key).request)}`, { otherRefundId: other.id }) : null;
}

export interface RefundRequest {
  readonly bookingId: string;
  /**
   * Only this payment of the booking: the others are not looked at. Support has to name it where more than one can be refunded
   * (owner, 2026-12-22), after it was shown them (refundChoice.ts).
   */
  readonly paymentId?: string;
  /** With `paymentId`: what the person who chose was shown as left to refund. When it is another sum now, nothing is sent. */
  readonly seenRemainingMinor?: number;
  readonly actorUserId: string;
  /** Decided by the ROUTE from the verified token and the booking, never from the body. */
  readonly actorIsAdmin: boolean;
  readonly trigger: RefundTrigger;
  readonly amountMinor?: number;
  /** support_decision only: how much the traveller already has of refunds that failed, repeated from the refusal `already_has_money`. */
  readonly alreadyHasMinor?: number;
  /** The caller's Idempotency-Key bound to their party and hashed by the route (see checkout.ts ConfirmRequest). */
  readonly requestKey?: string;
  /**
   * Support asks through the refund route. It always names the payment, also where only one can be refunded at the moment
   * (owner, 2026-12-22), and it says which failed refunds of the booking it was shown: this one may be made in their place.
   */
  readonly byPerson?: { readonly seenFailedRefundIds: readonly string[] };
  /** This refund carries out the reviewed settlement of the booking: it returns the fee that review approved. */
  readonly reviewed?: true;
  /** No person is asking (rentBuddyRequestSweeper.ts): nothing is sent while a person has to decide about one that failed. */
  readonly worker?: true; /** Whoever asked for this refund first has left. It goes on in their role and with their party, as its record has them. */ readonly inNameOf?: Pick<RefundRecord, "requestedByRole" | "requestedByPartyId">;
}

const READ_FAILED = refusal(503, "degraded_unavailable", "We couldn't load this booking's payment. Nothing was refunded. Please try again.");

/**
 * The Buddy has been sent this booking's money. Who covers a refund now is an open Finance decision
 * (rab/decision-pack.md, "Separate prior-payout decision"), and until it is made the journal refuses the entry
 * (3822, payment_balance_rules). Ask before the money moves: a refund that leaves the processor and cannot be
 * booked is one nobody here would ever see.
 */
async function priorPayoutRefusal(deps: PaymentSliceDeps, payment: BookingPaymentRecord, row: RefundRecord, sent: boolean): Promise<SliceOutcome | null> {
  if (!payment.payoutId) return null;
  const unread = sent ? unconfirmed(503, "store_unavailable") : READ_FAILED;
  const payout = await deps.store.getPayout(payment.payoutId);
  if (!payout.ok || !payout.value) return unread;
  if (!payoutMayHaveLeft(payout.value)) return null;
  // One that failed at the bank and is asked for again has its money: it came back to the Buddy's balance, and no payout
  // takes it while the refund is still owed (payouts.ts, rab_charge_position). Nobody has to cover it a second time.
  if (attemptOf(row.idempotencyKey).n > 1) {
    const covered = await deps.store.refundCovered(payment.id, row, row.amountMinor ?? payment.amountCapturedMinor - payment.amountRefundedMinor);
    if (!covered.ok) return unread;
    if (covered.value) return null;
  }
  return refusal(409, "prior_payout_review", `The Buddy has already been paid for this booking, or is being paid now. Finance must decide who covers this refund before it is sent. ${sent ? "It was asked for before that, and was not asked again." : "Nothing was refunded."}`, sent ? { unresolved: "refund_outcome_unknown" } : {});
}

const paymentsAskedFor = async (deps: PaymentSliceDeps, req: RefundRequest): ReturnType<PaymentSliceDeps["store"]["listPaymentsForBooking"]> => {
  const all = await deps.store.listPaymentsForBooking(req.bookingId);
  return all.ok && req.paymentId ? { ok: true, value: all.value.filter((p) => p.id === req.paymentId) } : all;
};

/**
 * The payment that support's refund is about. Nobody guesses which one: where more than one can be refunded it has to be named.
 * The provider key of a refund carries its payment, so the same request key with another payment would be a second refund.
 */
async function chosenPayment(deps: PaymentSliceDeps, req: RefundRequest, asked: readonly BookingPaymentRecord[]): Promise<SliceOutcome | { readonly payments: readonly BookingPaymentRecord[] }> {
  if (req.paymentId && asked.length === 0) return refusal(404, "payment_not_found", "This booking has no such payment. Nothing was refunded.");
  const all = req.paymentId ? await deps.store.listPaymentsForBooking(req.bookingId) : { ok: true as const, value: asked };
  if (!all.ok) return READ_FAILED;
  const unseen = req.byPerson ? await unseenFailures(deps, all.value, req.byPerson.seenFailedRefundIds) : null;
  for (const p of req.requestKey ? all.value.filter((x) => x.intentRef) : []) {
    const rows = await deps.store.listRefundsForPayment(p.id);
    if (!rows.ok) return READ_FAILED;
    if (!rows.value.some((r) => r.idempotencyKey === `rab-refund:${p.id}:support_decision:req:${req.requestKey}`)) continue;
    if (!req.paymentId || req.paymentId === p.id) {
      // Asked again after a lost answer it is the refund on record. One that failed or was stopped would be sent anew.
      const stands = rows.value.some((r) => attemptOf(r.idempotencyKey).request === `rab-refund:${p.id}:support_decision:req:${req.requestKey}` && !ended(r) && r.state !== "refused");
      return !stands && unseen ? unseen : { payments: [p] };
    }
    return refusal(409, "refund_terms_changed", "This request was already made for another payment of the booking. Nothing was changed or sent. A new decision needs a new request.", { changed: ["payment"], paymentId: p.id });
  }
  const refundable = all.value.filter((p) => REFUNDABLE_STATES.includes(p.state));
  if (!req.paymentId && refundable.length > (req.byPerson ? 0 : 1)) return refusal(409, "payment_choice_required", "Look at the payments of this booking and say which one is refunded. Nothing was refunded.", { paymentIds: refundable.map((p) => p.id) });
  return refundable.length > 0 && unseen ? unseen : { payments: asked };
}

/** The refusal when a refund of the booking failed, nobody has decided about it yet, and whoever asks now was not shown it. */
async function unseenFailures(deps: PaymentSliceDeps, payments: readonly BookingPaymentRecord[], seen: readonly string[]): Promise<SliceOutcome | null> {
  const open: string[] = [];
  for (const p of payments.filter((x) => x.intentRef)) {
    const rows = await readRefunds(deps, p);
    if (!rows.ok) return READ_FAILED;
    open.push(...undecidedFailures(p, rows.value).map((r) => r.id));
  }
  if (open.every((id) => seen.includes(id))) return null;
  return refusal(409, "failed_refund_not_seen", "A refund of this booking failed, and the traveller may still be owed it. Look at the payments again before you refund. Nothing was refunded.", { undecidedFailedRefundIds: open });
}

/** Was the same request recorded for another payment of the booking at this moment? Then neither is sent: which one was meant is not known. */
async function askedForAnother(deps: PaymentSliceDeps, payments: readonly BookingPaymentRecord[], row: RefundRecord): Promise<boolean | null> {
  const mine = `rab-refund:${row.bookingPaymentId}:support_decision:req:`, { request } = attemptOf(row.idempotencyKey);
  if (!request.startsWith(mine)) return false;
  for (const p of payments.filter((x) => x.intentRef && x.id !== row.bookingPaymentId)) {
    const rows = await deps.store.listRefundsForPayment(p.id);
    if (!rows.ok) return null;
    if (rows.value.some((r) => r.state !== "refused" && attemptOf(r.idempotencyKey).request === `rab-refund:${p.id}:support_decision:req:${request.slice(mine.length)}`)) return true;
  }
  return false;
}

/** The key a reviewed settlement asks under (settleReviewedSegment). The review is bound to its request through it. */
const reviewKey = (bookingId: string): string => `segment/${bookingId}`;

type Denial = { readonly httpStatus: number; readonly error: string; readonly message: string };

/** The Buddy's cancellation is the traveller's to claim when our own record has it, with the times that say it counts. */
function notForTheTraveller(b: Pick<BookingForPayment, "startsAt" | "cancelledAt"> & { readonly status?: string }): Denial | null {
  if (b.status !== "cancelled_by_buddy") return { httpStatus: 403, error: "forbidden", message: "Only the Buddy or support can record that the Buddy cancelled." };
  if ([b.startsAt, b.cancelledAt].every((t) => Number.isFinite(Date.parse(t ?? "")))) return null;
  return { httpStatus: 409, error: "contact_support", message: "We can't tell whether this booking had started when it was cancelled, so this refund goes through support." };
}

/** Who may ask for which refund. Authorization alone: whether anything is left to refund is decided after it. */
function refundPermission(trigger: RefundTrigger, role: RefundActorRole, booking: BookingForPayment): Denial | null {
  const deny = (message: string): Denial => ({ httpStatus: 403, error: "forbidden", message });
  switch (trigger) {
    case "provider_cancelled": return role === "traveler" ? notForTheTraveller(booking) : null;
    case "service_unavailable":
    case "safety_issue_upheld": return role === "admin" ? null : deny("Only support can issue this refund.");
    case "cancelled_before_service": return role === "traveler" || role === "admin" ? null : deny("Only the traveller can cancel their booking for a refund.");
    case "price_reduced":
    case "support_decision": return role === "admin" ? null : deny("Only support can decide this refund.");
  }
}

/** What one request for a refund asks: bound to the refund it records the first time, and compared on every repeat. */
interface AskedTerms {
  /** What support was shown as left to refund. It is no term of the request: asked again after a lost answer, more may be known. */
  readonly seenLeft?: number;
  readonly trigger: RefundTrigger;
  readonly role: RefundActorRole;
  /** The traveller's or Buddy's payment party; null for support, which acts for the platform. */
  readonly partyId: string | null;
  /** "full", or the amount support decided. */
  readonly amount: "full" | number;
  readonly reviewed: boolean;
  /** No person asks (RefundRequest). */
  readonly worker: boolean;
}

/** A refund already recorded for this request. */
interface Asked {
  readonly payment: BookingPaymentRecord;
  /** The first attempt: the instructions as they were first recorded. */
  readonly original: RefundRecord;
  /** The attempt the key stands for now; none when the next press is a new one (currentAttempt). */
  readonly current: RefundRecord | undefined;
  /** The request's key carries `full`: one full refund per trigger per charge, whatever amount that came to. */
  readonly full: boolean;
}

/**
 * The refunds this request already recorded, at most one on each charge of the booking. A support decision is found by
 * its request key. One for everything that was left used to be recorded as the charge's one full support refund, without
 * that key: it is this request only when it is for the same amount and nothing that came after it explains the press.
 */
async function findAsked(deps: PaymentSliceDeps, payments: readonly BookingPaymentRecord[], terms: AskedTerms, requestKey: string | undefined): Promise<{ readonly ok: true; readonly value: readonly Asked[] } | { readonly ok: false }> {
  const found: Asked[] = [];
  const seqs = terms.trigger === "price_reduced" ? [`req:${requestKey}`] : terms.trigger === "support_decision" && requestKey ? [`req:${requestKey}`, "full"] : ["full"];
  for (const payment of payments.filter((p) => p.intentRef)) {
    const rows = await deps.store.listRefundsForPayment(payment.id);
    if (!rows.ok) return { ok: false };
    for (const seq of seqs) {
      const base = `rab-refund:${payment.id}:${terms.trigger}:${seq}`;
      const original = rows.value.find((r) => r.idempotencyKey === base);
      if (!original) continue;
      if (seq === "full" && terms.amount !== "full" &&
        ((original.amountMinor ?? payment.amountCapturedMinor - payment.amountRefundedMinor) !== terms.amount || overtaken(payment, rows.value, original, terms.amount))) continue;
      found.push({ payment, original, current: currentAttempt(rows.value, base, payment).row, full: seq === "full" });
      break;
    }
  }
  return { ok: true, value: found };
}

/** Which of the request's terms differ from those it first recorded. Empty when it is the same request. */
function changedTerms(asked: Asked, terms: AskedTerms): string[] {
  const o = asked.original, changed: string[] = [];
  if (o.reason !== terms.trigger) changed.push("trigger");
  if (o.currency !== asked.payment.amount.currency) changed.push("currency");
  if (!asked.full && o.amountMinor !== terms.amount) changed.push("amount");
  if (o.requestedByRole !== terms.role || (o.requestedByPartyId ?? null) !== (terms.role === "admin" ? null : terms.partyId)) changed.push("party");
  // A review is told by its request key, which requestBookingRefund checks first. Only a support refund that an older server
  // recorded without one needs the fee to tell: after a failed refund any other may leave the fee out as well (returnsFee).
  if (!terms.reviewed && asked.full && terms.trigger === "support_decision" && o.refundPlatformFee === false) changed.push("review");
  return changed;
}

/** How often one call looks again at a refund that others are asking for too. */
const CLAIM_ATTEMPTS = 5;
/**
 * How long a refund that was just sent belongs to the call that sent it. Longer than that call can take (six provider
 * requests of 20 s each, StripeConnectProvider.ts). rab_refund_in_flight (4392) holds the same time.
 */
export const REFUND_LEASE_MS = 180_000;
/** Is another call still waiting for the provider's answer to this refund? Either side of now: clocks differ. */
const inFlight = (row: RefundRecord, now: Date): boolean =>
  row.state === "pending" && row.refundRef === null && Math.abs(now.getTime() - Date.parse(row.updatedAt)) < REFUND_LEASE_MS;
/** Finance decided that this failed refund is not asked for again (4393). */
const GIVEN_UP = refusal(409, "refund_given_up", "Finance decided that this refund is not asked for again. Nothing was refunded. A new decision needs a new request.");
const IN_PROGRESS = refusal(409, "refund_in_progress", "A refund for this booking is already being processed. Nothing else was refunded.");
/** It was made after all, and Finance found that the traveller has the money by bank transfer as well. Then it failed again. */
const hadTwice = (minor: number): SliceOutcome =>
  refusal(409, "refund_had_twice", "The traveller already has money of this refund by bank transfer. Nothing was sent again. Finance closes the refund with that amount, and opens it again if the money came back.", { hadMinor: minor });

/** Support asks for another amount, under a new request. That can be meant, so it goes once the request says the same figure (`alreadyHasMinor`). */
const alreadyHas = (refundIds: readonly string[], hadMinor: number, left: number, currency: string): SliceOutcome =>
  refusal(409, "already_has_money", "The traveller already has money of an earlier refund of this payment by bank transfer. Nothing was refunded. Finance settles that refund first, or support asks again and states how much the traveller already has.", { refundIds, hadMinor, leftMinor: Math.max(0, left), currency });

/** For a worker: a person decides first. */
const UNDECIDED = refusal(409, "refund_failed_before", "A refund of this charge failed at the payment provider. Somebody decides first whether it is asked for again. Nothing was refunded.");

/** Execute a refund (or the cancellation of an uncaptured payment) for a booking. */
export async function requestBookingRefund(deps: PaymentSliceDeps, req: RefundRequest): Promise<SliceOutcome> {
  const byPrice = req.trigger === "price_reduced";
  if (!(byPrice ? req.worker && req.requestKey && req.paymentId : REFUND_TRIGGERS.includes(req.trigger))) return refusal(400, "invalid_payload", "Unknown refund reason.");
  const b = await deps.store.loadBooking(req.bookingId);
  if (!b.ok) return READ_FAILED;
  if (!b.value) return refusal(404, "not_found", "Booking not found.");
  const booking = b.value;
  const role: RefundActorRole | null = req.actorIsAdmin
    ? "admin" : req.inNameOf ? req.inNameOf.requestedByRole
    : booking.travelerId === req.actorUserId ? "traveler"
    : booking.buddyUserId === req.actorUserId ? "buddy"
    : null;
  if (!role) return refusal(403, "forbidden", "You are not a party to this booking.");
  // Authorize before anything else: a caller who may not ask for this refund learns nothing about one on file.
  const denied = refundPermission(req.trigger, role, booking);
  if (denied) return refusal(denied.httpStatus, denied.error, denied.message);
  if (forAnAmount(req.trigger) && (typeof req.amountMinor !== "number" || !Number.isSafeInteger(req.amountMinor) || req.amountMinor <= 0)) {
    return refusal(400, "invalid_payload", "A support refund needs a positive amount in minor units.");
  }
  // A reviewed refund is asked under its review's own key, and nothing else is: the key carries the review.
  if (req.reviewed && req.requestKey !== reviewKey(booking.bookingId)) return refusal(400, "invalid_payload", "A reviewed refund is asked under its review's key.");
  if (!req.reviewed && req.requestKey === reviewKey(booking.bookingId)) {
    return refusal(409, "refund_terms_changed", "This request key belongs to a Finance review. Nothing was changed or sent.", { changed: ["review"] });
  }

  const ps = await paymentsAskedFor(deps, req);
  if (!ps.ok) return READ_FAILED;
  // Who asked is recorded by ROLE and, for a traveller or a buddy, by their
  // payment party — never by profile id (OD-PAY-8). Support is recorded as a role.
  let requesterParty: string | null = req.inNameOf?.requestedByPartyId ?? null;
  if (role !== "admin" && !req.inNameOf) {
    const p = await deps.store.partyForProfile(req.actorUserId);
    if (!p.ok) return READ_FAILED;
    requesterParty = p.value;
  }
  const terms: AskedTerms = { trigger: req.trigger, role, partyId: requesterParty, amount: forAnAmount(req.trigger) ? req.amountMinor! : "full", reviewed: req.reviewed === true || byPrice, worker: req.worker === true, ...(req.paymentId && req.seenRemainingMinor !== undefined && { seenLeft: req.seenRemainingMinor }) };
  // What a lower price gives back is sent only as it was recorded: that record is what is owed, with the fee that belongs to it.
  for (const p of byPrice ? ps.value : []) {
    const known = await deps.store.findPaymentByIntent(p.provider, p.intentRef ?? "");
    if (!known.ok) return READ_FAILED;
    if (!known.value?.refundAllocation?.parts?.some((x) => x.request === `rab-refund:${p.id}:price_reduced:req:${req.requestKey}` && x.refundMinor === req.amountMinor)) {
      return refusal(409, "change_not_recorded", "No agreed price change on record asks for this refund. Nothing was refunded.");
    }
  }

  let payments = ps.value;
  if (req.trigger === "support_decision" && !req.reviewed && !req.worker) {
    const chosen = await chosenPayment(deps, req, payments);
    if ("httpStatus" in chosen) return chosen;
    payments = chosen.payments;
  }
  const asked = await findAsked(deps, payments, terms, req.requestKey);
  if (!asked.ok) return READ_FAILED;
  // A full refund gives back everything the booking took: each charge that has money left or was asked about before.
  // Support decides an amount, and that is one refund of one charge.
  const everything = !forAnAmount(req.trigger);
  const refundable = payments.filter((p) => REFUNDABLE_STATES.includes(p.state));
  // A review names no payment. The database refuses it where more than one was paid (4311, 4317); here none is ever guessed.
  if (req.reviewed && asked.value.length === 0 && refundable.length > 1) return refusal(409, "payment_choice_required", "This booking has more than one payment that can be refunded, and its review does not say which one. Nothing was refunded.", { paymentIds: refundable.map((p) => p.id) });
  const charges = everything
    ? payments.filter((p) => refundable.includes(p) || asked.value.some((a) => a.payment.id === p.id))
    : asked.value.length > 0 ? [asked.value[0]!.payment] : refundable.slice(0, 1);
  if (charges.length === 0 && byPrice) return refusal(409, "payments_changed", "This booking's payment can no longer be refunded in part. Nothing was refunded.");
  if (charges.length === 0 && req.paymentId && req.trigger === "support_decision") return refusal(409, "payment_not_refundable", "This payment holds no money that can be refunded now. Nothing was refunded.", { paymentId: req.paymentId });
  if (charges.length === 0) return cancelOpenAttempts(deps, booking, payments, req.trigger);

  const answers: SliceOutcome[] = [];
  for (const charge of charges) {
    answers.push(await refundCharge(deps, req, { booking, role, requesterParty, terms, charge, asked: asked.value.find((a) => a.payment.id === charge.id) }));
  }
  const answer = answerForAll(charges, answers);
  if (!everything) return answer;
  // Whoever may ask for a refund ends every attempt that is still open, also when the paid charge is not refunded: nobody
  // wants to pay this booking once more (owner, 2026-12-18). Who may not ask was turned away above.
  const left = await endOpenAttempts(deps, payments, CANCEL_REASON[req.trigger]);
  if (left.length === 0) return answer;
  return outcome(answer.httpStatus >= 300 ? answer.httpStatus : 202, { ...answer.body, openPayments: left.length, message: `${String(answer.body["message"])} ${STILL_OPEN}` });
}

/** True beside a refund and beside a refusal of one. */
const STILL_OPEN = "Another payment attempt for this booking is still open with the payment provider and may still go through. Ask again shortly to have it cancelled.";

/** One answer for every charge of the booking. With one charge it is that charge's own answer. */
function answerForAll(charges: readonly BookingPaymentRecord[], answers: readonly SliceOutcome[]): SliceOutcome {
  if (answers.length === 1) return answers[0]!;
  const refunds = answers.map((a, i) => ({ paymentId: charges[i]!.id, httpStatus: a.httpStatus, refundId: a.body["refundId"] ?? null, state: a.body["state"] ?? null, error: a.body["error"] ?? null }));
  const refused = answers.find((a) => a.httpStatus >= 300);
  if (!refused) {
    // The one that is furthest from done speaks for all.
    const last = answers.find((a) => a.httpStatus === 202 && a.body["replayed"] !== true) ?? answers.find((a) => a.httpStatus === 202) ?? answers[0]!;
    return outcome(last.httpStatus, { ...last.body, refunds });
  }
  if (answers.every((a) => a.httpStatus >= 300)) return outcome(refused.httpStatus, { ...refused.body, refunds });
  return outcome(refused.httpStatus, { ...refused.body, refunds, message: "This booking was paid more than once. One payment is being refunded. Another could not be refunded yet. Please ask again or contact support." });
}

/** Nothing to give back: end what could still be captured. "Cancelled" is said only once no attempt is left that can be. */
async function cancelOpenAttempts(deps: PaymentSliceDeps, booking: BookingForPayment, payments: readonly BookingPaymentRecord[], trigger: RefundTrigger): Promise<SliceOutcome> {
  const open = payments.filter(mayStillBeTaken);
  const taken = payments.filter((p) => p.amountCapturedMinor > 0);
  if (open.length === 0) {
    return refusal(409, "nothing_to_refund", taken.some((p) => p.state === "refunded")
      ? "Everything paid for this booking has already been refunded. Nothing else was refunded."
      : taken.length > 0 ? "This booking's payment is disputed with the payer's bank, and the dispute decides it. Nothing was refunded."
      : "No payment was taken for this booking.");
  }
  const r = await endBookingAttempts(deps, booking.bookingId, CANCEL_REASON[trigger], payments);
  if (!r.ok) return refusal(503, "degraded_unavailable", "The pending payment was ended, but we couldn't check this booking's other payments. Please ask again.");
  const { left } = r;
  if (left.length > 0) {
    const unsure = left.find((l) => !l.answered);
    return unsure
      ? refusal(left.some((l) => l.retriable) ? 503 : 409, "cancel_failed", "The pending payment could not be cancelled, and it may still go through. Please try again or contact support.", { reason: unsure.reason, openPayments: left.length })
      : refusal(409, "payment_reconciling", "The payment provider has not confirmed cancellation. The payment may still go through.", { reason: left[0]!.reason, openPayments: left.length });
  }
  // Another attempt may have been opened, or an event booked, while these were being ended.
  if (r.stillOpen > 0 || r.captured) return refusal(409, "payment_reconciling", "This booking's payments changed while they were being cancelled. A payment may still go through. Please ask again.");
  if (taken.length === 0) {
    const s = await deps.store.setBookingPaymentStatus(booking.bookingId, "failed");
    if (!s.ok) return READ_FAILED;
  }
  return outcome(200, {
    canceled: true, refunded: false, paymentId: open[0]!.id, ...(open.length > 1 && { paymentIds: open.map((p) => p.id) }),
    message: taken.length === 0 ? "The pending payment was cancelled. You were not charged." : "The pending payment was cancelled. It was not charged. Nothing was changed about what was paid before.",
  });
}

/** What every charge of one request shares, and the charge itself. */
interface ChargeRefund {
  readonly booking: BookingForPayment;
  readonly role: RefundActorRole;
  readonly requesterParty: string | null;
  readonly terms: AskedTerms;
  readonly charge: BookingPaymentRecord;
  /** What this request already recorded on the charge. */
  readonly asked: Asked | undefined;
}

async function refundCharge(deps: PaymentSliceDeps, req: RefundRequest, { booking, role, requesterParty, terms, charge: captured, asked }: ChargeRefund): Promise<SliceOutcome> {
  // A request already on file is answered from what it recorded, before anything new is decided: the same request gets
  // its own refund back, and a changed one is refused with the first one left as it was.
  if (asked) {
    const answer = await answerAsked(deps, booking, asked, terms);
    if (answer) return answer;
  }
  if (!REFUNDABLE_STATES.includes(captured.state)) {
    return refusal(409, "nothing_to_refund", captured.state === "refunded"
      ? "Everything paid for this booking has already been refunded. Nothing else was refunded."
      : "This booking's payment is disputed with the payer's bank, and the dispute decides it. Nothing was refunded.");
  }
  const decision = decideRefund({ trigger: req.trigger, role, booking, payment: captured, now: deps.now(), amountMinor: req.amountMinor });
  if (!decision.ok) return refusal(decision.httpStatus, decision.error, decision.message);
  if (!captured.intentRef) return READ_FAILED;

  const prior = await readRefunds(deps, captured);
  if (!prior.ok) return READ_FAILED;
  // One FULL refund per trigger per payment: a retried request is the same refund, not a second one.
  // A support refund is keyed by the caller's request key when there is one, also when it is all that is left: a
  // double-submitted decision is ONE refund, two deliberate decisions are two. One on file goes on under its own key.
  const full = terms.amount === "full", seq = full ? "full" : req.requestKey ? `req:${req.requestKey}` : String(prior.value.length + 1);
  const base = asked?.original.idempotencyKey ?? `rab-refund:${captured.id}:${req.trigger}:${seq}`;
  const { key: idempotencyKey, row: existing, failed } = currentAttempt(prior.value, base, captured);
  if (failed?.hadTwiceMinor) return hadTwice(failed.hadTwiceMinor);
  if (existing) {
    // Recorded under this key after the lookup above, or a full refund whose amount the provider has not stated yet.
    const original = prior.value.find((x) => x.idempotencyKey === base) ?? existing;
    return (await answerAsked(deps, booking, { payment: captured, original, current: existing, full }, terms)) ?? READ_FAILED;
  }
  // Finance gave a refund of everything up. Another reason for everything is the same question, and support decides an amount.
  if (full && fullRefundGivenUp(prior.value)) return GIVEN_UP;
  // F11 (verifier): `refundable` above is computed from what the WEBHOOK has
  // booked. A different refund still `requested` or `pending` at the provider is
  // money already on its way back, so a second refund is refused HERE, before it
  // reaches the provider. A retry of THIS request (same key) is answered above.
  const { underWay, remaining, left } = leftToRefund(captured, prior.value);
  if (underWay || remaining <= 0) return IN_PROGRESS;
  // Nothing is recorded for an outdated screen. One that is overtaken from here on is stopped by dispatch.
  if (terms.seenLeft !== undefined && terms.seenLeft !== left) return changedSinceShown(left);
  if (!full && req.amountMinor! > left) return moreThanLeft(left);
  // Support may decide this in place of a refund that failed, and the traveller may have the money of that one by bank transfer.
  // So it is said once, before anything is recorded or sent. A reviewed settlement cannot answer that: Finance ends the failed one first.
  const has = prior.value.filter((r) => ended(r) && (r.hadTwiceMinor ?? 0) > 0), hadMinor = has.reduce((sum, r) => sum + r.hadTwiceMinor!, 0);
  if (req.trigger === "support_decision" && hadMinor > 0 && req.alreadyHasMinor !== hadMinor) return alreadyHas(has.map((r) => r.id), hadMinor, left, captured.amount.currency);
  if (req.worker && undecidedFailures(captured, prior.value).length > 0) return UNDECIDED;
  const anew = refundedAnew(prior.value, idempotencyKey);
  if (anew) return anew;
  // Before the provider's list is read: the adapter looks for money given by hand since this time when it sends.
  const askedAt = deps.now().toISOString(), byHand = await refundedByHand(deps, captured, prior.value, base);
  if (byHand) return byHand;
  if (full && left <= 0) return GIVEN_UP;
  const amount = full ? fullAmount(failed, left, remaining) : decision.amount;
  let approved: number | null = null;
  if (terms.reviewed) {
    const a = await approvedFee(deps, captured, idempotencyKey);
    if (!a.ok) return READ_FAILED;
    approved = a.value;
  }
  const refundPlatformFee = await returnsFee(deps, captured, idempotencyKey, full ? amount : req.amountMinor!, approved, prior.value);
  const record: RefundRecord = {
    id: deps.newId(),
    bookingPaymentId: captured.id,
    provider: deps.provider.id,
    idempotencyKey,
    refundRef: null,
    state: "requested",
    reason: decision.reason,
    // What support decided is stated, also when it is everything: a later attempt is for that amount and no other.
    amountMinor: full ? (amount === "full" ? null : amount) : req.amountMinor!,
    currency: captured.amount.currency,
    refundPlatformFee,
    requestedByRole: role,
    requestedByPartyId: role === "admin" ? null : requesterParty,
    lastSnapshot: null,
    createdAt: askedAt,
    updatedAt: askedAt,
  };
  const paidOut = await priorPayoutRefusal(deps, captured, record, false);
  if (paidOut) return paidOut;
  // Record it as asked for, then look again: a payout that starts in between sees this row, or is seen by dispatch.
  const opened = await deps.store.insertRefund(record);
  if (!opened.ok) {
    if (!opened.conflict) return READ_FAILED;
    // Another call stored this request first. Its row holds the instructions, and the provider's answer belongs to it.
    const again = await deps.store.listRefundsForPayment(captured.id);
    const stored = again.ok ? again.value.find((x) => x.idempotencyKey === idempotencyKey) : undefined;
    if (!again.ok || !stored) return READ_FAILED;
    const original = again.value.find((x) => x.idempotencyKey === base) ?? stored;
    return (await answerAsked(deps, booking, { payment: captured, original, current: stored, full }, terms)) ?? READ_FAILED;
  }
  const answer = await dispatch(deps, booking.bookingId, record, terms, true);
  const open = undecidedFailures(captured, prior.value).filter((r) => attemptOf(r.idempotencyKey).request !== base).map((r) => r.id);
  // Support may be making this one in its place. The answer names it, because Finance has to give it up then.
  return role === "admin" && open.length > 0 ? { ...answer, body: { ...answer.body, undecidedFailedRefundIds: open } } : answer;
}

/**
 * Answer a request whose refund is already recorded. Changed terms are refused and the record is left as it was. One
 * the provider has taken is answered from the record: it is never sent again, however long ago its key was used. One
 * that was stopped before it was sent is decided again and goes out under its own instructions; one recorded and not
 * yet answered goes out, or is asked about, under the same key. Null when the same decision goes out again as a new
 * attempt (currentAttempt).
 */
async function answerAsked(deps: PaymentSliceDeps, booking: BookingForPayment, asked: Asked, terms: AskedTerms): Promise<SliceOutcome | null> {
  const changed = changedTerms(asked, terms);
  if (changed.length > 0) {
    return refusal(409, "refund_terms_changed", "This request was already made with different terms. Nothing was changed or sent. A new decision needs a new request.", { refundId: asked.original.id, changed });
  }
  const row = asked.current;
  if (!row) return null;
  if (givenUp(row)) return GIVEN_UP;
  if (row.refundRef) return receipt(deps, asked.payment, row, terms.reviewed);
  if (row.state !== "refused") return dispatch(deps, booking.bookingId, row, terms, false);
  // Stopped before it was sent: sending it now is a new decision about money that may have moved since.
  const p = asked.payment;
  const decision = decideRefund({ trigger: terms.trigger, role: terms.role, booking, payment: p, now: deps.now(), amountMinor: row.amountMinor ?? p.amountCapturedMinor - p.amountRefundedMinor });
  if (!decision.ok) return refusal(decision.httpStatus, decision.error, decision.message);
  const again = reopen(row, deps.now());
  const reopened = await deps.store.updateRefund(row.id, again, { states: ["refused"], refundRef: null, updatedAt: row.updatedAt });
  if (!reopened.ok && !reopened.conflict) return READ_FAILED;
  // Another call reopened it first: that call holds it now, and this one goes on as a repeat of it, from the row as it is.
  return dispatch(deps, booking.bookingId, { ...row, ...again }, terms, reopened.ok);
}

/**
 * Open a `refused` refund again, when nothing happened on its charge since. The provider may be what refused it, and then it
 * holds that answer under the same key, so the row says since when: a `requested` refund with `firstSentAt` goes out as it
 * was or not at all (recheck).
 */
const reopen = (row: RefundRecord, now: Date) => ({ state: "requested" as const, firstSentAt: row.updatedAt, updatedAt: stampAfter(row.updatedAt, now) });

/**
 * Send a recorded refund under its own key and instructions.
 *
 * A `requested` refund is with nobody. It is checked again against the payment as it is NOW (its payout link,
 * its state and every other refund of it), and then claimed by moving it to `pending`, the only state a refund is sent
 * from. The claim writes a smaller amount in the same step when less than it asks for may go. A refund recorded first and
 * a payout marked first each look at the other after their own write, so at most one of the two leaves; the claim makes the
 * same true of two presses of one refund and of the call closing it. `opened` says this call recorded or reopened it: a
 * refusal here then closes it as `refused`, unsent. The report names what a cancelled booking still holds besides.
 *
 * A `pending` refund without a provider reference may already be with the provider. While the call that sent it can
 * still be waiting (REFUND_LEASE_MS) a second press sends nothing and writes nothing, so the first call can record the
 * answer it gets, a refusal included. After that it is asked again under the same key, which cannot refund twice while
 * the provider keeps the key, unless a payout has left since. When the charge can no longer be refunded, because a
 * dispute was opened on it or it went back some other way, or less is left of it than was asked for, the provider is asked
 * what became of the first request and nothing is sent. What the provider never answers, Finance settles
 * (refundReconciliation.ts).
 *
 * Either way the call first writes its own stamp on the row, as it was when it looked. When somebody has written it
 * since, it looks again: nothing is sent on an old view, and a call that was asked before sees that it is not alone.
 *
 * A `requested` refund that must not be sent now is closed as `refused` by whoever finds that out, because left open it
 * would hold its charge out of every payout. Asking again opens it.
 *
 * A worker sends nothing while a person has to decide about a refund of the charge that failed: it only asks the provider
 * what became of one that may be there.
 */
async function dispatch(deps: PaymentSliceDeps, bookingId: string, recorded: RefundRecord, { reviewed, worker, seenLeft }: Pick<AskedTerms, "reviewed" | "worker" | "seenLeft">, opened: boolean): Promise<SliceOutcome> {
  let row = recorded;
  for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt++) {
    if (inFlight(row, deps.now())) return IN_PROGRESS;
    const held: RefundCasKey = { states: [row.state], refundRef: null, updatedAt: row.updatedAt };
    const updatedAt = stampAfter(row.updatedAt, deps.now());
    const first = row.state === "requested";
    const unread = first ? READ_FAILED : unconfirmed(503, "store_unavailable");
    let payment: BookingPaymentRecord | undefined;
    /** Stop, and say `why`, unless the refund has been taken by another call since: then say what its row says now. */
    const close = async (why: SliceOutcome): Promise<SliceOutcome> => {
      if (first && (why !== READ_FAILED || (opened && attempt === 0))) {
        const closed = await deps.store.updateRefund(row.id, { state: "refused", firstSentAt: null, updatedAt }, held);
        if (closed.ok) return why;
      }
      const now = await reread(deps, row);
      if (now?.refundRef && payment) return receipt(deps, payment, now, reviewed);
      if (!first || now?.state === "requested" || now?.state === "refused") return why;
      return unconfirmed(503, now ? "asked_by_another_call" : "store_unavailable");
    };
    const ps = await deps.store.listPaymentsForBooking(bookingId);
    if (!ps.ok) return close(unread);
    payment = ps.value.find((p) => p.id === row.bookingPaymentId);
    if (!payment?.intentRef) return close(unread);
    let approved: number | null = null;
    if (reviewed) {
      const a = await approvedFee(deps, payment, row.idempotencyKey);
      if (!a.ok) return close(unread);
      approved = a.value;
    }
    const rows = await readRefunds(deps, payment);
    if (!rows.ok) return close(unread);
    const waits = worker && undecidedFailures(payment, rows.value).length > 0, { remaining, left } = leftToRefund(payment, rows.value.filter((x) => x.id !== row.id));
    if (first && !reviewed && !worker) {
      const another = await askedForAnother(deps, ps.value, row);
      if (another === null) return close(unread);
      if (another) return close(refusal(409, "refund_terms_changed", "The same request was made for another payment of the booking at this moment. Nothing was sent for this one. A new decision needs a new request.", { changed: ["payment"] }));
    }
    // This row is on record already, so another refund either is counted in `left` or will find this one.
    if (first && seenLeft !== undefined && seenLeft !== left) return close(changedSinceShown(left));
    const checked = !first ? await priorPayoutRefusal(deps, payment, row, true) : waits ? UNDECIDED : await recheck(deps, payment, row, rows.value, approved);
    if (checked && "httpStatus" in checked) return close(checked);
    // The clock's own time, before the request goes out: the provider never had it earlier. The row's stamp can be later.
    const claim = { state: "pending" as const, updatedAt, ...checked, ...(first && { firstSentAt: deps.now().toISOString() }) };
    const taken = await deps.store.updateRefund(row.id, claim, held);
    if (taken.ok) return sendRefund(deps, payment, { ...row, ...claim }, approved, { unsentYet: first ? row : null, lookOnly: waits || (row.amountMinor ?? remaining) > left,
      outsideMinor: heldForOutsideMinor(rows.value), justAsked: opened && attempt === 0 && !row.firstSentAt });
    if (!taken.conflict) return close(unread);
    const now = await reread(deps, row);
    if (!now) return unconfirmed(503, "store_unavailable");
    if (now.refundRef) return receipt(deps, payment, now, reviewed);
    if (now.state !== "requested" && now.state !== "pending") {
      return refusal(409, "refund_withdrawn", "This refund was stopped before it was sent. Nothing was refunded.", { refundId: now.id, state: now.state });
    }
    row = now;
  }
  return IN_PROGRESS;
}

/** The refund as it is now, or null when it cannot be read. */
async function reread(deps: PaymentSliceDeps, row: RefundRecord): Promise<RefundRecord | null> {
  const rows = await deps.store.listRefundsForPayment(row.bookingPaymentId);
  return (rows.ok && rows.value.find((x) => x.id === row.id)) || null;
}

/**
 * Why a `requested` refund must not be sent now, from the payment and its refunds as they are now. Null when it goes out as
 * it is. One for everything may ask for more than is left, when Finance recorded since that the traveller was paid a part of
 * it outside the provider, or another refund was made: then the amount that goes out, and the fee that belongs to it. The
 * provider holds an answer to one it may have seen under that key and amount, so that one is stopped, and goes out as a new
 * attempt when it is asked for again (currentAttempt).
 */
async function recheck(deps: PaymentSliceDeps, payment: BookingPaymentRecord, row: RefundRecord, rows: readonly RefundRecord[], approved: number | null): Promise<SliceOutcome | Pick<RefundRecord, "amountMinor" | "refundPlatformFee"> | null> {
  if (!REFUNDABLE_STATES.includes(payment.state)) {
    return refusal(409, "payments_changed", "This booking's payment changed before the refund was sent. Nothing was refunded.", { paymentState: payment.state });
  }
  const { request } = attemptOf(row.idempotencyKey), others = rows.filter((x) => x.id !== row.id), everything = request.endsWith(":full");
  // Two refunds recorded together each see the other here, and both stop: neither is sent, and either may be asked again.
  const { underWay, remaining, left } = leftToRefund(payment, others);
  if (underWay || remaining <= 0) return IN_PROGRESS;
  if ((everything && left <= 0) || (forEverything(request) && fullRefundGivenUp(others))) return GIVEN_UP;
  const anew = refundedAnew(rows, row.idempotencyKey);
  if (anew) return anew;
  const less = (row.amountMinor ?? remaining) > left;
  if (less && !everything) return moreThanLeft(left);
  if (row.firstSentAt && (less || othersSince(others, { ...row, updatedAt: row.firstSentAt }))) return CHANGED_SINCE;
  const terms = less ? { amountMinor: left, refundPlatformFee: await returnsFee(deps, payment, row.idempotencyKey, left, approved, others) } : null;
  return (await priorPayoutRefusal(deps, payment, { ...row, ...terms }, false)) ?? terms;
}

/** The refund the provider already has, as recorded. It is not sent again; the rest of its fee may still follow it. */
async function receipt(deps: PaymentSliceDeps, payment: BookingPaymentRecord, row: RefundRecord, reviewed: boolean): Promise<SliceOutcome> {
  if (ended(row)) {
    return refusal(422, "refund_failed", "The payment provider did not complete this refund. Nothing was refunded. It can be asked for again.", { refundId: row.id, state: row.state });
  }
  let approved: number | null = null;
  let feeUnread = false;
  if (reviewed) {
    const a = await approvedFee(deps, payment, row.idempotencyKey);
    if (a.ok) approved = a.value;
    else feeUnread = true; // the refund is on record all the same: its fee is answered as still to come
  }
  const fee = row.state === "succeeded" && payment.intentRef ? await returnRefundFee(deps, payment.intentRef, { book: false }) : null;
  // A settled full refund has a final receipt. A pending fee still needs reconciliation.
  const final = payment.state === "refunded" && row.state === "succeeded" && !feeUnread && fee?.state !== "pending";
  return outcome(final ? 200 : 202, {
    refundId: row.id,
    state: row.state,
    amount: { amountMinor: row.amountMinor, currency: row.currency },
    platformFeeRefundedMinor: fee?.returnedMinor ?? row.lastSnapshot?.platformFeeRefundedMinor ?? null,
    ...((feeUnread || fee?.state === "pending") && { platformFeeReturn: "pending" }),
    ...(approved === null ? {} : { approvedPlatformFeeMinor: approved, platformFeeReturn: fee?.state ?? (row.state === "succeeded" || payment.platformFeeRefundedMinor >= approved ? "returned" : "pending") }),
    replayed: true,
    message: row.state === "succeeded" ? "This refund was already issued." : "This refund was already asked for. It is final when the payment provider confirms it.",
  });
}

/**
 * The attempt a request key stands for now. A refund the provider took and later reported failed or cancelled is over:
 * its key can only replay it, so the same decision goes out again under the next one, unless Finance gave it up. With `p`,
 * so does one that was refused when something happened on its charge since: less is left than it asks for, or another
 * refund was made or failed. Otherwise a refused one is opened again, so asking often records nothing new.
 */
function currentAttempt(rows: readonly RefundRecord[], base: string, p?: BookingPaymentRecord): { readonly key: string; readonly row: RefundRecord | undefined; readonly failed: RefundRecord | undefined } {
  let failed: RefundRecord | undefined;
  for (let n = 1; ; n++) {
    const key = n === 1 ? base : `${base}:again:${n}`;
    const row = rows.find((r) => r.idempotencyKey === key);
    if (row?.state === "refused" && (rows.some((r) => r.idempotencyKey === `${base}:again:${n + 1}`) || (p && outdated(p, rows, row)))) continue;
    if (!row || row.notRepeatedBy || !ended(row)) return { key, row, failed };
    failed = row;
  }
}

/** Would this refused refund now go out on other terms than it was recorded with? */
function outdated(p: BookingPaymentRecord, rows: readonly RefundRecord[], refused: RefundRecord): boolean {
  const { remaining, left } = leftToRefund(p, rows);
  return othersSince(rows, refused) || (attemptOf(refused.idempotencyKey).request.endsWith(":full") && left > 0 && (refused.amountMinor ?? remaining) > left);
}

/**
 * What these refunds leave on their charge. `remaining` has not gone back: one the provider answered `succeeded` counts
 * until its intent webhook moves amountRefundedMinor, with everything the provider said had gone back when it made it, so
 * the largest of the three is what is gone. `left` of it may still be sent: what the traveller was paid outside the provider
 * (4393, rab_close_failed_refund) may not, whoever asks for it.
 */
export function leftToRefund(p: BookingPaymentRecord, refunds: readonly RefundRecord[]): { readonly underWay: boolean; readonly refunded: number; readonly remaining: number; readonly left: number } {
  const standing = refunds.filter((r) => r.state === "requested" || r.state === "pending" || r.state === "succeeded"), known = p.lastSnapshot ? Date.parse(p.lastSnapshot.updatedAt) : 0;
  const said = standing.map(({ state, lastSnapshot: s }) => (state === "succeeded" && s?.chargeRefundedMinor !== undefined && !(known > Date.parse(s.chargeReadAt ?? s.updatedAt)) ? s.chargeRefundedMinor : 0));
  const byRows = standing.reduce((sum, r) => sum + (r.amountMinor ?? p.amountCapturedMinor), 0), remaining = p.amountCapturedMinor - Math.max(p.amountRefundedMinor, byRows, ...said);
  const done = standing.filter((r) => r.state === "succeeded").reduce((sum, r) => sum + (r.amountMinor ?? p.amountCapturedMinor), 0);
  return { underWay: standing.some((r) => r.state !== "succeeded"), refunded: Math.min(p.amountCapturedMinor, Math.max(p.amountRefundedMinor, done, ...said)), remaining, left: remaining - heldForOutsideMinor(refunds) };
}

const changedSinceShown = (left: number): SliceOutcome =>
  refusal(409, "payment_changed_since", "What is left to refund of this payment has changed since it was shown. Look at it again. Nothing was refunded.", { remainingMinor: Math.max(0, left) });

const moreThanLeft = (left: number): SliceOutcome =>
  refusal(409, "amount_exceeds_refundable", "That amount is more than is left to refund on this booking. What was paid to the traveller another way counts as well. Nothing was refunded.", { leftMinor: Math.max(0, left) });
/** For one that was refused before: asked for again, it goes out on the terms of now. */
const CHANGED_SINCE = refusal(409, "payments_changed", "Another refund of this booking's payment was made or failed at this moment. Nothing was refunded. Please ask again.");

/**
 * How much a full refund asks for. The first one asks for everything that is left and names no amount, unless the
 * traveller was paid some of it outside the provider. After one that failed it is for what that one was, and never for
 * more than is left: other money that came back meanwhile belongs to another refund, which is asked for again or given up
 * by itself.
 */
function fullAmount(failed: RefundRecord | undefined, left: number, remaining: number): "full" | number {
  if (failed && failed.amountMinor !== null) return Math.min(failed.amountMinor, left);
  return left < remaining ? left : "full";
}

/**
 * Ask again for a refund that failed after the provider had taken it, on the terms that were decided. For support, who
 * may no longer have the key of the first request: a bank can turn a refund down weeks later. Asked twice it is one refund.
 */
export async function repeatRefund(deps: PaymentSliceDeps, payment: BookingPaymentRecord, row: RefundRecord): Promise<SliceOutcome> {
  const { request } = attemptOf(row.idempotencyKey), reviewed = request === `rab-refund:${payment.id}:support_decision:req:${reviewKey(payment.bookingId)}` || row.reason === "price_reduced";
  const rows = await readRefunds(deps, payment);
  if (!rows.ok) return READ_FAILED;
  const { key, row: current, failed } = currentAttempt(rows.value, request, payment);
  if (failed?.hadTwiceMinor) return hadTwice(failed.hadTwiceMinor);
  if (current && givenUp(current)) return GIVEN_UP;
  if (current && attemptOf(current.idempotencyKey).n === 1) return refusal(409, "refund_not_failed", "This refund has not failed at the payment provider. Nothing was refunded.", { state: current.state });
  if (current?.refundRef) return receipt(deps, payment, current, reviewed);
  const how = { reviewed, worker: false };
  if (current && current.state !== "refused") return dispatch(deps, payment.bookingId, current, how, false);
  if (!REFUNDABLE_STATES.includes(payment.state)) return refusal(409, "payments_changed", "This booking's payment can no longer be refunded. Nothing was refunded.", { paymentState: payment.state });
  const full = request.endsWith(":full");
  if (full && fullRefundGivenUp(rows.value)) return GIVEN_UP;
  const askedAt = deps.now().toISOString(); // before the provider's list is read, as in refundCharge
  const instead = refundedAnew(rows.value, key) ?? await refundedByHand(deps, payment, rows.value, request);
  if (instead) return instead;
  let approved: number | null = null;
  if (reviewed) {
    const a = await approvedFee(deps, payment, key);
    if (!a.ok) return READ_FAILED;
    approved = a.value;
  }
  const last = failed ?? row, { underWay, remaining, left } = leftToRefund(payment, rows.value);
  if (underWay || remaining <= 0) return IN_PROGRESS;
  // One that named no amount was for everything that was left, whatever its key says.
  const stated = full ? null : last.amountMinor;
  if (stated !== null && stated > left) return moreThanLeft(left);
  if (left <= 0) return GIVEN_UP;
  const amount = stated ?? fullAmount(last, left, remaining);
  const again = current && reopen(current, deps.now()), refundPlatformFee = current ? current.refundPlatformFee : await returnsFee(deps, payment, key, amount, approved, rows.value);
  const next: RefundRecord = current ? { ...current, ...again } : {
    ...last, id: deps.newId(), idempotencyKey: key, refundRef: null, state: "requested", lastSnapshot: null, firstSentAt: null,
    // Support asks, whoever asked before.
    amountMinor: amount === "full" ? null : amount, requestedByRole: "admin", requestedByPartyId: null, createdAt: askedAt, updatedAt: askedAt,
    refundPlatformFee,
  };
  const paidOut = await priorPayoutRefusal(deps, payment, next, false);
  if (paidOut) return paidOut;
  const opened = current && again ? await deps.store.updateRefund(current.id, again, { states: ["refused"], refundRef: null, updatedAt: current.updatedAt }) : await deps.store.insertRefund(next);
  if (!opened.ok) return opened.conflict ? IN_PROGRESS : READ_FAILED;
  return dispatch(deps, payment.bookingId, next, how, true);
}

/** Reasons that are given before a refund is sent. A lost answer is never one of them. `notSent` on an answer says the same. */
const NOT_SENT: ReadonlySet<string> = new Set<UnavailableReason>(["rate_limited", "payments_disabled", "provider_not_registered", "provider_not_certified", "key_absent", "unknown_key_prefix", "live_key_not_allowed"]);

/** The refund may have been made: it stays `pending`, with its original key for reconciliation. */
const unconfirmed = (httpStatus: number, reason: string): SliceOutcome =>
  refusal(httpStatus, "refund_failed", "The payment provider has not confirmed this refund. The request remains open for reconciliation. Support has the details.", { reason, unresolved: "refund_outcome_unknown" });

/**
 * Ask the provider for a recorded refund, then for the rest of its fee. Safe to repeat for the same record.
 * The provider is asked for what the record says, never for what a later request asked: the record holds the terms.
 * `unsentYet` is the row as it was before this call claimed it, and null when it may have been sent before. `lookOnly`
 * sends nothing new. What the traveller was paid outside the provider is told to it: only the provider knows at that moment
 * everything that went back on the charge. `justAsked` says this very call recorded the request: otherwise its time may be
 * another server's, and money given by hand counts as given since when it was given a little before.
 *
 * A refusal says that nothing was refunded only to the first call that asked, and only while nobody has asked since: an
 * earlier request may have been carried out and its answer lost, and a later one is refused for reasons of its own, such
 * as the API key. Everything else leaves the refund `pending`, which keeps its charge out of every payout until the
 * provider's answer or its event is recorded. That is recorded whoever else has asked since, but never over a final one.
 */
async function sendRefund(deps: PaymentSliceDeps, payment: BookingPaymentRecord, record: RefundRecord, approved: number | null,
  { unsentYet, lookOnly, outsideMinor, justAsked }: { readonly unsentYet: RefundRecord | null; readonly lookOnly: boolean; readonly outsideMinor: number; readonly justAsked: boolean }): Promise<SliceOutcome> {
  const first = unsentYet !== null;
  const r = await deps.provider.refundPayment({
    idempotencyKey: record.idempotencyKey,
    askedAt: first && !justAsked ? new Date(Date.parse(record.createdAt) - CLOCKS_MS).toISOString() : record.createdAt,
    ...(outsideMinor > 0 && { chargeRefundedAtMostMinor: payment.amountCapturedMinor - outsideMinor }),
    ...(!first && { firstSentAt: record.firstSentAt ?? record.createdAt }),
    ...(!first && (lookOnly || !REFUNDABLE_STATES.includes(payment.state)) && { lookupOnly: true as const }),
    intent: { intentRef: payment.intentRef as string, chargeModel: payment.chargeModel, recipientRef: payment.recipientRef },
    amountMinor: record.amountMinor ?? "full",
    reason: record.reason,
    refundPlatformFee: record.refundPlatformFee,
    reverseTransfer: false, // direct charges: there is no transfer to reverse
  });
  if (r.status !== "ok") {
    // A key already used for something else says an earlier request exists; it is not a refusal of that one.
    const conflict = r.reason === "idempotency_conflict";
    const refused = r.status === "failed" && !r.retriable && !conflict;
    const unsent = ("notSent" in r && r.notSent === true) || (r.status === "unavailable" && NOT_SENT.has(r.reason));
    if (first && (refused || unsent)) {
      // Turned away for now, it is `requested` again: nobody has sent it, and the next call to take it is the first.
      const back = await deps.store.updateRefund(record.id, { state: refused ? "refused" : "requested", firstSentAt: refused ? null : unsentYet.firstSentAt ?? null, updatedAt: stampAfter(record.updatedAt, deps.now()) }, { states: ["pending"], refundRef: null, updatedAt: record.updatedAt });
      if (back.ok) return refusal(refused ? 422 : 503, "refund_failed", "The refund could not be issued right now. Support has the details.", { reason: r.reason });
    }
    // Another call, or the provider's event, may have recorded the answer by now.
    const now = await reread(deps, record);
    return now?.refundRef ? receipt(deps, payment, now, approved !== null) : unconfirmed(conflict ? 422 : 503, r.reason);
  }
  const w = await deps.store.updateRefund(record.id, { refundRef: r.value.refundRef, state: r.value.state, amountMinor: r.value.amount.amountMinor, lastSnapshot: r.value }, { states: ["pending", "refused", "requested"] });
  if (!w.ok) {
    const now = w.conflict ? await reread(deps, record) : null;
    return now?.refundRef ? receipt(deps, payment, now, approved !== null) : unconfirmed(503, "answer_not_recorded");
  }
  if (ended(r.value)) return receipt(deps, payment, { ...record, state: r.value.state }, approved !== null);
  const made = r.value.state === "succeeded", fee = made ? await returnRefundFee(deps, payment.intentRef as string, { book: false }) : null;
  return outcome(202, {
    refundId: record.id,
    state: r.value.state,
    amount: r.value.amount,
    platformFeeRefundedMinor: fee?.returnedMinor ?? r.value.platformFeeRefundedMinor,
    ...(fee?.state === "pending" && { platformFeeReturn: "pending" }),
    ...(approved === null ? {} : { approvedPlatformFeeMinor: approved, platformFeeReturn: fee?.state ?? (made ? "returned" : "pending") }),
    message: "Refund issued. It is final when the payment provider confirms it.",
  });
}

/**
 * Carry out what a reviewed settlement leaves to do with the provider, given the statement Finance was just shown.
 * The first time that is the refund itself. Asked again, it picks up whatever was lost on the way (the request, its
 * reply, or the fee that follows it) from the request as it was recorded; nothing new is decided. Null when the
 * provider has nothing left to do, and the statement stands as it is.
 */
export async function settleReviewedSegment(
  deps: PaymentSliceDeps,
  who: { readonly bookingId: string; readonly adminUserId: string },
  statement: { readonly state?: string; readonly refundDueMinor?: number | null },
): Promise<SliceOutcome | null> {
  const requestKey = `segment/${who.bookingId}`;
  if (statement.state === "refund_due") {
    return requestBookingRefund(deps, {
      bookingId: who.bookingId, actorUserId: who.adminUserId, actorIsAdmin: true, trigger: "support_decision",
      amountMinor: statement.refundDueMinor ?? undefined, requestKey, reviewed: true,
    });
  }
  if (statement.state !== "refund_pending" && statement.state !== "finance_reconciliation") return null;
  const ps = await deps.store.listPaymentsForBooking(who.bookingId);
  if (!ps.ok) return READ_FAILED;
  // A disputed or reversed charge is left alone: the dispute decides where that money goes.
  for (const p of ps.value.filter((x) => x.intentRef && (REFUNDABLE_STATES.includes(x.state) || x.state === "refunded"))) {
    const rows = await deps.store.listRefundsForPayment(p.id);
    if (!rows.ok) return READ_FAILED;
    const asked = [`req:${requestKey}`, "full"].map((seq) => currentAttempt(rows.value, `rab-refund:${p.id}:support_decision:${seq}`).row).find((r) => r !== undefined);
    if (!asked) continue;
    const a = await approvedFee(deps, p);
    if (!a.ok) return READ_FAILED;
    if (asked.state === "requested" || (asked.state === "pending" && !asked.refundRef)) return dispatch(deps, who.bookingId, asked, { reviewed: true, worker: false }, false);
    const fee = asked.state === "succeeded" && a.value !== null ? await returnRefundFee(deps, p.intentRef as string, { book: false }) : null;
    if (fee) return outcome(202, { refundId: asked.id, state: asked.state, approvedPlatformFeeMinor: a.value, platformFeeReturn: fee.state });
  }
  return null;
}
