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
 *   provider_cancelled        the BUDDY (the service provider) or an admin   → full
 *   service_unavailable       an admin                                       → full
 *   safety_issue_upheld       an admin (a safety report was upheld)          → full
 *   cancelled_before_service  the TRAVELLER, strictly before the start time  → full
 *                             (an unknown start time is not "before": support)
 *   support_decision          an admin, after the service began, with an
 *                             explicit amount — local rules are support's
 * Every refund returns the platform's fee IN PROPORTION (`refundPlatformFee:
 * true`): nothing here makes a fee non-refundable. There is no deposit.
 *
 * The one exception is a refund that carries out a Finance review (4317): it
 * returns the fee the review approved. A provider's proportion is taken over
 * the whole charge, and a named tip carries no fee, so the two differ. The
 * stated fee is a second call (`returnPlatformFee`). Where the provider cannot
 * make it, or it is not confirmed, the difference stays on the books and the
 * settlement stays in `finance_reconciliation`, which also holds the payout;
 * nothing is taken from a payout or written off for it.
 *
 * Money that was never captured is not "refunded": an open payment is
 * CANCELED with the provider instead, and nothing moves. The money of a
 * refund is booked when the provider's signed event reports it
 * (webhookProcessor.ts, from the intent's refunded counter), never here.
 */
import type { CancelReason, RefundReason } from "../PaymentProvider.js";
import { outcome, refusal, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import type { BookingForPayment, BookingPaymentRecord, BookingPaymentState, RefundRecord } from "./model.js";
import { payoutMayHaveLeft } from "./payouts.js";

export type RefundTrigger = "provider_cancelled" | "service_unavailable" | "safety_issue_upheld" | "cancelled_before_service" | "support_decision";
export const REFUND_TRIGGERS: readonly RefundTrigger[] = ["provider_cancelled", "service_unavailable", "safety_issue_upheld", "cancelled_before_service", "support_decision"];

export type RefundActorRole = "traveler" | "buddy" | "admin";

export type RefundDecision =
  | { readonly ok: true; readonly amount: "full" | number; readonly reason: RefundReason; readonly refundPlatformFee: true }
  | { readonly ok: false; readonly httpStatus: number; readonly error: string; readonly message: string };

const REFUNDABLE_STATES: readonly BookingPaymentState[] = ["succeeded", "partially_refunded"];

/**
 * Who may trigger what, and for how much. Pure: no I/O, no clock of its own.
 */
export function decideRefund(input: {
  readonly trigger: RefundTrigger;
  readonly role: RefundActorRole;
  readonly booking: Pick<BookingForPayment, "startsAt">;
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
      if (input.role !== "buddy" && input.role !== "admin") return deny(403, "forbidden", "Only the Buddy or support can record that the Buddy cancelled.");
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
      if (input.now.getTime() >= startMs) {
        return deny(409, "service_already_started", "This booking has already started. Refunds after the start are handled by support.");
      }
      return { ok: true, amount: "full", reason: "cancelled_before_service", refundPlatformFee: true };
    }
    case "support_decision": {
      if (input.role !== "admin") return deny(403, "forbidden", "Only support can decide this refund.");
      const a = input.amountMinor;
      if (typeof a !== "number" || !Number.isSafeInteger(a) || a <= 0) return deny(400, "invalid_payload", "A support refund needs a positive amount in minor units.");
      if (a > refundable) return deny(422, "amount_exceeds_refundable", "That is more than remains refundable on this payment.");
      return { ok: true, amount: a === refundable ? "full" : a, reason: "support_decision", refundPlatformFee: true };
    }
  }
}

const CANCEL_REASON: Record<RefundTrigger, CancelReason> = {
  provider_cancelled: "requested_by_recipient",
  service_unavailable: "service_unavailable",
  safety_issue_upheld: "safety",
  cancelled_before_service: "requested_by_payer",
  support_decision: "requested_by_payer",
};

/**
 * The fee Finance approved to give back on this charge, or null when no review stands on it. Read from the immutable
 * decision, so a repeated request asks for the same total whatever has been booked in between.
 */
async function approvedFee(deps: PaymentSliceDeps, payment: BookingPaymentRecord): Promise<{ readonly ok: true; readonly value: number | null } | { readonly ok: false }> {
  const p = await deps.store.findPaymentByIntent(payment.provider, payment.intentRef ?? "");
  if (!p.ok || !p.value) return { ok: false };
  const a = p.value.refundAllocation;
  return { ok: true, value: a ? a.taxCreditMinor + a.commissionCreditMinor : null };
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

export interface RefundRequest {
  readonly bookingId: string;
  readonly actorUserId: string;
  /** Decided by the ROUTE from the verified token and the booking, never from the body. */
  readonly actorIsAdmin: boolean;
  readonly trigger: RefundTrigger;
  readonly amountMinor?: number;
  /** The caller's Idempotency-Key bound to their party and hashed by the route (see checkout.ts ConfirmRequest). */
  readonly requestKey?: string;
  /** This refund carries out the reviewed settlement of the booking: it returns the fee that review approved. */
  readonly reviewed?: true;
}

const READ_FAILED = refusal(503, "degraded_unavailable", "We couldn't load this booking's payment. Nothing was refunded. Please try again.");

/**
 * The Buddy has been sent this booking's money. Who covers a refund now is an open Finance decision
 * (rab/decision-pack.md, "Separate prior-payout decision"), and until it is made the journal refuses the entry
 * (3822, payment_balance_rules). Ask before the money moves: a refund that leaves the processor and cannot be
 * booked is one nobody here would ever see.
 */
async function priorPayoutRefusal(deps: PaymentSliceDeps, payment: BookingPaymentRecord, asked?: RefundRecord): Promise<SliceOutcome | null> {
  if (!payment.payoutId) return null;
  const payout = await deps.store.getPayout(payment.payoutId);
  if (!payout.ok || !payout.value) return READ_FAILED;
  return payoutMayHaveLeft(payout.value)
    ? refusal(409, "prior_payout_review", `The Buddy has already been paid for this booking, or is being paid now. Finance must decide who covers this refund before it is sent. ${asked?.state === "requested" ? "It was asked for before that, and was not sent again." : "Nothing was refunded."}`)
    : null;
}

/** Execute a refund (or the cancellation of an uncaptured payment) for a booking. */
export async function requestBookingRefund(deps: PaymentSliceDeps, req: RefundRequest): Promise<SliceOutcome> {
  if (!REFUND_TRIGGERS.includes(req.trigger)) return refusal(400, "invalid_payload", "Unknown refund reason.");
  const b = await deps.store.loadBooking(req.bookingId);
  if (!b.ok) return READ_FAILED;
  if (!b.value) return refusal(404, "not_found", "Booking not found.");
  const booking = b.value;
  const role: RefundActorRole | null = req.actorIsAdmin
    ? "admin"
    : booking.travelerId === req.actorUserId ? "traveler"
    : booking.buddyUserId === req.actorUserId ? "buddy"
    : null;
  if (!role) return refusal(403, "forbidden", "You are not a party to this booking.");

  const ps = await deps.store.listPaymentsForBooking(booking.bookingId);
  if (!ps.ok) return READ_FAILED;
  const captured = ps.value.find((p) => REFUNDABLE_STATES.includes(p.state));
  const open = ps.value.find((p) => (p.providerCancelOwed || p.state === "awaiting_payment" || p.state === "processing") && p.intentRef);

  if (!captured) {
    if (!open || !open.intentRef) return refusal(409, "nothing_to_refund", "No payment was taken for this booking.");
    // Not captured: cancel the intent. Nothing moved, so nothing is refunded.
    const r = await deps.provider.cancelPaymentIntent({
      idempotencyKey: `${open.idempotencyKey}:cancel`,
      intent: { intentRef: open.intentRef, chargeModel: open.chargeModel, recipientRef: open.recipientRef },
      reason: CANCEL_REASON[req.trigger],
    });
    if (r.status !== "ok") {
      return refusal(r.status === "unavailable" || (r.status === "failed" && r.retriable) ? 503 : 409, "cancel_failed", "The pending payment could not be cancelled. Please try again or contact support.", { reason: r.reason });
    }
    if (r.value.state !== "canceled") {
      return refusal(409, "payment_reconciling", "The payment provider has not confirmed cancellation.");
    }
    const w = await deps.store.updatePayment(open.id, { state: "canceled", providerCancelOwed: false, intentState: r.value.state, updatedAt: deps.now().toISOString() });
    if (!w.ok) return READ_FAILED;
    const s = await deps.store.setBookingPaymentStatus(booking.bookingId, "failed");
    if (!s.ok) return READ_FAILED;
    return outcome(200, { canceled: true, refunded: false, paymentId: open.id, message: "The pending payment was cancelled. You were not charged." });
  }

  const decision = decideRefund({ trigger: req.trigger, role, booking, payment: captured, now: deps.now(), amountMinor: req.amountMinor });
  if (!decision.ok) return refusal(decision.httpStatus, decision.error, decision.message);
  if (!captured.intentRef) return READ_FAILED;

  // Who asked is recorded by ROLE and, for a traveller or a buddy, by their
  // payment party — never by profile id (OD-PAY-8). Support is recorded as a role.
  let requesterParty: string | null = null;
  if (role !== "admin") {
    const p = await deps.store.partyForProfile(req.actorUserId);
    if (!p.ok) return READ_FAILED;
    requesterParty = p.value;
  }
  const prior = await deps.store.listRefundsForPayment(captured.id);
  if (!prior.ok) return READ_FAILED;
  // One FULL refund per trigger per payment: a retried request is the same refund, not a second one.
  // A partial (support) refund is keyed by the caller's request key when there is
  // one: a double-submitted decision is ONE refund, two deliberate decisions are two.
  const seq = decision.amount === "full" ? "full" : req.requestKey ? `req:${req.requestKey}` : String(prior.value.length + 1);
  const { key: idempotencyKey, row: existing } = currentAttempt(prior.value, `rab-refund:${captured.id}:${req.trigger}:${seq}`);
  // F11 (verifier): `refundable` above is computed from what the WEBHOOK has
  // booked. A different refund still `requested` or `pending` at the provider is
  // money already on its way back, so a second refund is refused HERE, before it
  // reaches the provider. A retry of THIS request (same key) is not a second one.
  const others = prior.value.filter((x) => x.idempotencyKey !== idempotencyKey && x.state !== "failed" && x.state !== "canceled" && x.state !== "refused");
  if (!existing && others.some((x) => x.state === "requested" || x.state === "pending")) {
    return refusal(409, "refund_in_progress", "A refund for this booking is already being processed. Nothing else was refunded.");
  }
  // A refund the provider already answered `succeeded` counts too until its intent
  // webhook moves amountRefundedMinor: the larger of the two is what is gone.
  const capturedMinor = captured.amountCapturedMinor;
  const byRows = others.reduce((sum, x) => sum + (x.amountMinor ?? capturedMinor), 0);
  const remaining = capturedMinor - Math.max(captured.amountRefundedMinor, byRows);
  if (!existing && remaining <= 0) {
    return refusal(409, "refund_in_progress", "A refund for this booking is already being processed. Nothing else was refunded.");
  }
  if (!existing && decision.amount !== "full" && decision.amount > remaining) {
    return refusal(409, "amount_exceeds_refundable", "That amount is more than is left to refund on this booking. Nothing was refunded.");
  }
  let approved: number | null = null;
  if (req.reviewed) {
    const a = await approvedFee(deps, captured);
    if (!a.ok) return READ_FAILED;
    approved = a.value;
  }
  const now = deps.now().toISOString();
  let record: RefundRecord = existing ?? {
    id: deps.newId(),
    bookingPaymentId: captured.id,
    provider: deps.provider.id,
    idempotencyKey,
    refundRef: null,
    state: "requested",
    reason: decision.reason,
    amountMinor: decision.amount === "full" ? null : decision.amount,
    currency: captured.amount.currency,
    refundPlatformFee: approved === null || !canReturnExactFee(deps) || proportionFits(captured, decision.amount, approved),
    requestedByRole: role,
    requestedByPartyId: role === "admin" ? null : requesterParty,
    lastSnapshot: null,
    createdAt: now,
  };
  // One the provider has already taken is only being read again. Any other is about to be sent, the first time or not.
  if (!existing?.refundRef) {
    const paidOut = await priorPayoutRefusal(deps, captured, existing);
    if (paidOut) return paidOut;
    // Record it as asked for, then look again: a payout that starts in between sees this row, or is seen here.
    const opened = !existing ? await deps.store.insertRefund(record)
      : existing.state === "refused" ? await deps.store.updateRefund(record.id, { state: "requested" }, "refused") : null;
    if (opened && !opened.ok && !opened.conflict) return READ_FAILED;
    if (!existing && opened && !opened.ok) {
      // Another call stored this same request first. The provider's answer belongs to that row, not to this one.
      const again = await deps.store.listRefundsForPayment(captured.id);
      const stored = again.ok ? again.value.find((x) => x.idempotencyKey === idempotencyKey) : undefined;
      if (!stored) return READ_FAILED;
      record = stored;
    }
    const leaving = await priorPayoutRefusal(deps, captured, existing);
    // Only the call that opened it may close it: another may be sending the same refund by now.
    if (leaving?.httpStatus === 409 && opened?.ok) await deps.store.updateRefund(record.id, { state: "refused" }, "requested");
    if (leaving) return leaving;
  }
  return sendRefund(deps, captured, record, decision.amount, approved);
}

/**
 * The attempt a request key stands for now. A refund the provider took and later reported failed or cancelled is over:
 * its key can only replay it, so the same decision goes out again under the next one.
 */
function currentAttempt(rows: readonly RefundRecord[], base: string): { readonly key: string; readonly row: RefundRecord | undefined } {
  for (let n = 1; ; n++) {
    const key = n === 1 ? base : `${base}:again:${n}`;
    const row = rows.find((r) => r.idempotencyKey === key);
    if (!row || (row.state !== "failed" && row.state !== "canceled")) return { key, row };
  }
}

/** Ask the provider for a recorded refund, then for the rest of the approved fee. Safe to repeat for the same record. */
async function sendRefund(deps: PaymentSliceDeps, payment: BookingPaymentRecord, record: RefundRecord, amount: "full" | number, approved: number | null): Promise<SliceOutcome> {
  const r = await deps.provider.refundPayment({
    idempotencyKey: record.idempotencyKey,
    intent: { intentRef: payment.intentRef as string, chargeModel: payment.chargeModel, recipientRef: payment.recipientRef },
    amountMinor: amount,
    reason: record.reason,
    refundPlatformFee: record.refundPlatformFee,
    reverseTransfer: false, // direct charges: there is no transfer to reverse
  });
  if (r.status !== "ok") {
    const failedHard = r.status === "failed" && !r.retriable;
    // A key already used for something else says an earlier request exists; it is not a refusal of that one.
    if (failedHard && r.reason !== "idempotency_conflict") {
      const w = await deps.store.updateRefund(record.id, { state: "refused" });
      if (!w.ok) return READ_FAILED;
    }
    return refusal(failedHard ? 422 : 503, "refund_failed", "The refund could not be issued right now. Support has the details.", { reason: r.reason });
  }
  const w = await deps.store.updateRefund(record.id, { refundRef: r.value.refundRef, state: r.value.state, amountMinor: r.value.amount.amountMinor, lastSnapshot: r.value });
  if (!w.ok) return READ_FAILED;
  const fee = approved === null || r.value.state !== "succeeded" ? null : await returnApprovedFee(deps, payment, record, approved);
  return outcome(202, {
    refundId: record.id,
    state: r.value.state,
    amount: r.value.amount,
    platformFeeRefundedMinor: fee?.returnedMinor ?? r.value.platformFeeRefundedMinor,
    ...(approved === null ? {} : { approvedPlatformFeeMinor: approved, platformFeeReturn: fee?.state ?? "pending" }),
    message: "Refund issued. It is final when the payment provider confirms it.",
  });
}

type FeeReturn = { readonly state: "returned"; readonly returnedMinor: number } | { readonly state: "pending"; readonly returnedMinor: null };

/** Bring the fee returned on this charge up to the approved total. Unconfirmed is `pending`: the money already sent back stands either way. */
async function returnApprovedFee(deps: PaymentSliceDeps, payment: BookingPaymentRecord, record: RefundRecord, approved: number): Promise<FeeReturn> {
  const pending: FeeReturn = { state: "pending", returnedMinor: null };
  if (!canReturnExactFee(deps)) return pending;
  const r = await deps.provider.returnPlatformFee({
    idempotencyKey: `${record.idempotencyKey}:fee`,
    intent: { intentRef: payment.intentRef as string, chargeModel: payment.chargeModel, recipientRef: payment.recipientRef },
    totalReturnedMinor: approved,
  });
  return r.status === "ok" && r.value.platformFeeRefundedMinor === approved ? { state: "returned", returnedMinor: approved } : pending;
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
    if (asked.state === "requested") return (await priorPayoutRefusal(deps, p, asked)) ?? sendRefund(deps, p, asked, asked.amountMinor ?? "full", a.value);
    if (asked.state === "succeeded" && a.value !== null && p.platformFeeRefundedMinor < a.value) {
      const fee = await returnApprovedFee(deps, p, asked, a.value);
      return outcome(202, { refundId: asked.id, state: asked.state, approvedPlatformFeeMinor: a.value, platformFeeReturn: fee.state });
    }
  }
  return null;
}
