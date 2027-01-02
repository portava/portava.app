/**
 * checkout — a verified traveller pays a verified buddy for an accepted booking,
 * through the PaymentProvider contract, in the provider's TEST mode only.
 *
 *   quote     what will be charged and how it splits (shown before checkout)
 *   start     create the payment intent (direct charge on the buddy's account,
 *             the commission as a separate platform fee, automatic capture)
 *   confirm   the payer confirms with a payment method (server-side confirm;
 *             a native SDK may confirm with the client secret instead)
 *
 * Nothing here marks a booking PAID. Money is recognised only when the
 * provider's signed webhook says so (webhookProcessor.ts), and booked to the
 * ledger before any state changes. The answers here are `pending` at best.
 *
 * ── REFUSALS, IN THE ORDER THEY ARE CHECKED ─────────────────────────────────
 *   503 payments_unavailable      payments readiness is not operational (no
 *                                 provider / live key refused / not certified /
 *                                 no market enabled / tax not configured)
 *   404 not_found                 no such booking (or not readable as one)
 *   403 forbidden                 the caller is not the booking's traveller
 *   409 booking_not_payable       not accepted yet, or already started/ended
 *   409 already_paid              a payment for this booking succeeded
 *   403 (identity codes)          either person is not a current, real,
 *                                 verified adult, or is restricted
 *   409 buddy_payments_not_ready  the buddy has no provider account, or the
 *                                 provider says it cannot be charged/paid out
 *   422 quote_changed             the total differs from the one the traveller
 *                                 was shown
 *   402 payment_declined          the provider declined (nothing moved)
 * A failed read anywhere is 503 and creates nothing.
 */
import {
  intentHandle,
  selectChargeModel,
  type PaymentIntentSnapshot, type PaymentIntentState,
  type PaymentResult,
} from "../PaymentProvider.js";
import { quoteBookingCharge, type BookingQuote } from "./bookingQuote.js";
import { outcome, refusal, stampAfter, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import {
  PAYABLE_BOOKING_STATUSES,
  RETRYABLE_PAYMENT_STATES,
  type BookingForPayment,
  type BookingPaymentRecord,
  type BookingPaymentState,
  type RecipientRecord,
} from "./model.js";
import { creationOf, endAttempt, endOpenAttempts, mayStillBeTaken, withIntent } from "./openAttempts.js";

const PAID_STATES: readonly BookingPaymentState[] = ["succeeded", "partially_refunded", "refunded", "disputed", "reversed"];
export const OPEN_STATES: readonly BookingPaymentState[] = ["creating", "awaiting_payment", "processing"];

export const UNAVAILABLE = () => refusal(503, "payments_unavailable", "Payments are not available right now. No charge was made.");
export const READ_FAILED = () => refusal(503, "degraded_unavailable", "We couldn't verify the current payment status. Check this booking again before starting another payment.");

export const NOT_PAYABLE = () => refusal(409, "booking_not_payable", "This booking can't be paid for in its current state.");
/** An earlier attempt is over here, and the provider has not confirmed its end. */
export const END_OWED = () => refusal(503, "payments_unavailable", "The provider is checking an earlier payment attempt. Check this booking again shortly.", { reason: "provider_cancel_owed" });

export const awaitingReconciliation = (paymentId: string) => refusal(
  503, "payment_reconciliation_pending",
  "The payment outcome is being checked. Reopen this booking to check its status before trying another payment method.",
  { paymentId },
);

/** What the database answers when the booking changed after it was read here. */
const CHECKOUT_REFUSALS: Readonly<Record<string, string>> = {
  booking_already_captured: "This booking has already been paid for.",
  earlier_payment_outcome_required: "An earlier payment for this booking is still being checked. Please try again in a moment.",
  booking_not_payable: "This booking can no longer accept a payment confirmation.",
  no_open_payment: "There is no payment waiting to be confirmed for this booking.",
  trail_booking_price_changed: "The price of a booking on a Trail can't be paid after a change yet. Please contact support. No charge was made.",
  payment_not_in_app: "This booking was agreed with part of the price paid directly to your Buddy, so it can't be paid in the app. No charge was made. Please contact support.",
  price_revision_superseded: "The price of this booking changed. Please review the new total. No charge was made.",
};

/** The intent's provider state, as the slice's own lifecycle. */
export function stateFromIntent(s: PaymentIntentSnapshot): BookingPaymentState {
  switch (s.state) {
    case "requires_payment_method":
    case "requires_confirmation":
    case "requires_action":
      return "awaiting_payment";
    case "processing":
    case "requires_capture":
      return "processing";
    case "canceled":
      return "canceled";
    case "succeeded":
      if (s.amountRefundedMinor > 0) return s.amountRefundedMinor >= s.amountCapturedMinor ? "refunded" : "partially_refunded";
      return "succeeded";
  }
}

interface Loaded {
  readonly booking: BookingForPayment & { readonly travelerId: string };
  readonly payments: readonly BookingPaymentRecord[];
  /** The two people agreed on another price after the booking was made, and `booking.serviceMinor` is that price. */
  readonly priceChanged: boolean;
}

/** Load and authorise. Answers the refusal, or the booking and its payments. */
export async function loadForTraveller(deps: PaymentSliceDeps, bookingId: string, actorUserId: string): Promise<SliceOutcome | Loaded> {
  const b = await deps.store.loadBooking(bookingId);
  if (!b.ok) return READ_FAILED();
  if (!b.value) return refusal(404, "not_found", "Booking not found.");
  if (b.value.travelerId !== actorUserId) return refusal(403, "forbidden", "Only the traveller on this booking can pay for it.");
  const p = await deps.store.listPaymentsForBooking(bookingId);
  if (!p.ok) return READ_FAILED();
  const agreed = deps.agreedServiceMinor ? await deps.agreedServiceMinor(bookingId) : null;
  if (agreed && !agreed.ok) return READ_FAILED();
  if (agreed?.value == null) return { booking: { ...b.value, travelerId: actorUserId }, payments: p.value, priceChanged: false };
  return { booking: { ...b.value, travelerId: actorUserId, serviceMinor: agreed.value }, payments: p.value, priceChanged: true };
}

export const isOutcome = (v: SliceOutcome | Loaded): v is SliceOutcome => "httpStatus" in v;

/** The buddy's provider account, validated live with the provider. */
export async function readyRecipient(deps: PaymentSliceDeps, booking: BookingForPayment): Promise<SliceOutcome | RecipientRecord> {
  const notReady = refusal(409, "buddy_payments_not_ready", "This Buddy can't receive in-app payments yet, so this booking can't be paid for. No charge was made.");
  if (!booking.buddyUserId) return notReady;
  // The buddy is named by their payment PARTY from here on (3821), never by profile.
  const party = await deps.store.partyForProfile(booking.buddyUserId);
  if (!party.ok) return READ_FAILED();
  if (!party.value) return notReady;
  const r = await deps.store.getRecipient(party.value);
  if (!r.ok) return READ_FAILED();
  if (!r.value || r.value.provider !== deps.provider.id) return notReady;
  const v = await deps.provider.validateRecipient(r.value.recipientRef);
  if (v.status === "failed" || v.status === "unavailable") return v.status === "unavailable" && v.retriable ? UNAVAILABLE() : notReady;
  if (v.status !== "ok" || !v.value.chargesEnabled || !v.value.payoutsEnabled) return notReady;
  return { ...r.value, country: v.value.country, settlementCurrency: v.value.settlementCurrency };
}

export const isRecipient = (v: SliceOutcome | RecipientRecord): v is RecipientRecord => "recipientRef" in v;

export function payableNow(booking: BookingForPayment): boolean {
  return !booking.settlementHold && (PAYABLE_BOOKING_STATUSES.includes(booking.status) ||
    booking.status === "in_progress" && booking.handoffVerified === true);
}

export interface QuoteRequest {
  readonly bookingId: string;
  readonly actorUserId: string;
  /** A tip the traveller chose to add. 0 when none. */
  readonly tipMinor?: number;
}

export async function buildQuote(deps: PaymentSliceDeps, booking: BookingForPayment, recipient: RecipientRecord, requestedTip?: number): Promise<SliceOutcome | BookingQuote> {
  if (booking.serviceMinor === null) return READ_FAILED();
  // Place of supply: an in-person service is supplied where it is performed, so
  // the buyer market is the booking's service country. Which jurisdiction taxes
  // what is the TaxProvider's answer per market; this only states the facts.
  const buyerMarket = booking.serviceCountry ?? recipient.country;
  if (booking.reviewedTipMinor !== undefined && requestedTip !== undefined && booking.reviewedTipMinor !== requestedTip)
    return refusal(409, "fresh_payer_approval_required", "Review a new booking offer to change the designated tip.");
  const tipMinor = booking.reviewedTipMinor ?? requestedTip ?? 0;
  const q = await quoteBookingCharge(
    { serviceMinor: booking.serviceMinor, tipMinor, currency: booking.currency, buyerMarket, sellerMarket: recipient.country },
    deps.tax,
  );
  if (!q.ok) {
    if (q.reason === "tax_not_configured" || q.reason === "tax_unavailable") return refusal(503, "payments_unavailable", "Payments are not available for this booking's location yet. No charge was made.", { reason: q.reason });
    return refusal(422, "quote_unavailable", "This booking can't be priced for payment.", { reason: q.reason });
  }
  return q.quote;
}

export const isQuote = (v: SliceOutcome | BookingQuote): v is BookingQuote => "components" in v;

/** GET the quote: every line the traveller is shown before paying. Makes no provider call except validating the buddy's account. */
export async function quoteBookingPayment(deps: PaymentSliceDeps, req: QuoteRequest): Promise<SliceOutcome> {
  if (!deps.paymentsOperational().operational) return UNAVAILABLE();
  const loaded = await loadForTraveller(deps, req.bookingId, req.actorUserId);
  if (isOutcome(loaded)) return loaded;
  if (!payableNow(loaded.booking)) return NOT_PAYABLE(); if (loaded.booking.paymentMode !== "full_in_app") return NOT_IN_APP();
  const recipient = await readyRecipient(deps, loaded.booking);
  if (!isRecipient(recipient)) return recipient;
  const q = await buildQuote(deps, loaded.booking, recipient, req.tipMinor);
  if (!isQuote(q)) return q;
  return outcome(200, { quote: quoteBody(q) });
}

export function quoteBody(q: BookingQuote) {
  return {
    total: q.amount,
    lines: q.lines,
    commission: { rate: q.commission.display, bps: q.commission.bps, ruleVersion: q.commission.version },
    deposit: null,
    refundPolicy:
      "Full refund if your Buddy cancels, the service is unavailable, a safety report is upheld, or you cancel before the service starts. " +
      "After the service starts, contact support. Fees are refunded with the payment when a refund applies.",
  };
}

export interface StartCheckoutRequest extends QuoteRequest {
  /** The total shown to the traveller. Required for a revised price, settlement terms or tax on a reviewed price. */
  readonly expectedTotalMinor?: number;
}

/**
 * POST checkout. Where the last check before the capture is installed, the answer has no client secret: with it the payer's
 * card form could take the money past that check. They pay through confirmBookingPayment.
 */
export async function startBookingCheckout(deps: PaymentSliceDeps, req: StartCheckoutRequest): Promise<SliceOutcome> {
  const r = await openCheckout(deps, req);
  return deps.clearFirstCapture && "clientSecret" in r.body ? { ...r, body: { ...r.body, clientSecret: null } } : r;
}

/** Create (or resume) the payment intent for an accepted booking. */
async function openCheckout(deps: PaymentSliceDeps, req: StartCheckoutRequest): Promise<SliceOutcome> {
  if (!deps.paymentsOperational().operational) return UNAVAILABLE();
  const loaded = await loadForTraveller(deps, req.bookingId, req.actorUserId);
  if (isOutcome(loaded)) return loaded;
  const { booking, payments } = loaded;
  if (payments.some((p) => PAID_STATES.includes(p.state))) return refusal(409, "already_paid", "This booking has already been paid for.");
  // A retryable label cannot undo a recorded capture. Wait for reconciliation
  // before creating another intent or handing an existing intent to the payer.
  const captured = payments.find((p) => p.amountCapturedMinor > 0);
  if (captured) return awaitingReconciliation(captured.id);
  if (!payableNow(booking)) { await settleOwedCancels(deps, payments); return NOT_PAYABLE(); } if (booking.paymentMode !== "full_in_app") return NOT_IN_APP(); const owed = await settleOwedCancels(deps, payments); if (owed) return owed; // Step 5(b): an earlier declined intent is closed first

  const parties = await deps.bookingParties(booking);
  if (!parties.allowed) return refusal(parties.httpStatus, parties.code, parties.message, { side: parties.side });

  const recipient = await readyRecipient(deps, booking);
  if (!isRecipient(recipient)) return recipient;

  const quote = await buildQuote(deps, booking, recipient, req.tipMinor);
  if (!isQuote(quote)) return quote;
  // A coordinated reservation covers service only. Require the traveller to
  // acknowledge the current total before creating or resuming a taxed intent.
  const needsReview = loaded.priceChanged || booking.reviewedTipMinor !== undefined ||
    (booking.hasReviewedPrice && quote.components.taxMinor > 0);
  if ((needsReview || req.expectedTotalMinor !== undefined) && req.expectedTotalMinor !== quote.amount.amountMinor) {
    return refusal(422, "quote_changed", "The price changed since it was shown. Please review the new total. No charge was made.", { quote: quoteBody(quote) });
  }

  const market = deps.provider.marketSupport({ recipientCountry: recipient.country, presentmentCurrency: quote.amount.currency });
  const model = selectChargeModel(deps.provider.capabilities(), market, "refuse");
  if (!model.ok) {
    return refusal(503, "payments_unavailable", "In-app payment isn't available for this Buddy's country yet. No charge was made.", { reason: model.reason });
  }

  // Read again: an attempt was just ended above, or somebody opened, paid or cancelled one meanwhile.
  const current = await deps.store.listPaymentsForBooking(booking.bookingId);
  if (!current.ok) return READ_FAILED();
  const paid = current.value.find((p) => p.amountCapturedMinor > 0 || PAID_STATES.includes(p.state));
  if (paid) return awaitingReconciliation(paid.id);
  if (current.value.some((p) => p.providerCancelOwed)) return END_OWED();
  const open = current.value.find((p) => OPEN_STATES.includes(p.state));
  const attemptNo = open ? open.attemptNo : current.value.length + 1;
  const idempotencyKey = open ? open.idempotencyKey : `rab-checkout:${booking.bookingId}:${attemptNo}`;
  const now = deps.now().toISOString();

  let record: BookingPaymentRecord;
  if (open) {
    if (open.state !== "processing" && !atAgreedPrice(open, booking)) return anotherPrice(deps, open);
    if (open.amount.amountMinor !== quote.amount.amountMinor || open.amount.currency !== quote.amount.currency ||
        open.recipientPartyId !== recipient.partyId || open.components.tipMinor !== quote.components.tipMinor ||
        open.components.taxMinor !== quote.components.taxMinor || open.components.serviceMinor !== quote.components.serviceMinor) {
      // An open attempt was created for a different total. It must not be confirmed for an amount nobody sees now.
      return refusal(409, "payment_in_progress", "A payment for a different amount is already in progress for this booking. Please contact support.");
    }
    record = open;
    if (open.state !== "creating" && open.intentRef) {
      const intent = await deps.provider.getPaymentIntent({ intentRef: open.intentRef, chargeModel: open.chargeModel, recipientRef: open.recipientRef });
      if (intent.status !== "ok" || intent.value.state !== "canceled" || intent.value.amountCapturedMinor > 0) return answerIntent(deps, record, intent, quote);
      // The provider ended it, and nothing here says so yet: this press opens the next one.
      const over = await deps.store.updatePaymentIfUnchanged(open.id, open, { state: "canceled", intentState: "canceled", updatedAt: stampAfter(open.updatedAt, deps.now()) });
      return over.ok ? openCheckout(deps, req) : READ_FAILED();
    }
  } else {
    record = {
      id: deps.newId(),
      bookingId: booking.bookingId,
      attemptNo,
      provider: deps.provider.id,
      idempotencyKey,
      intentRef: null,
      recipientRef: recipient.recipientRef,
      recipientPartyId: recipient.partyId,
      chargeModel: model.chargeModel,
      state: "creating",
      intentState: null,
      amount: quote.amount,
      components: quote.components,
      platformFee: quote.platformFee,
      commissionBps: quote.commission.bps,
      commissionRuleVersion: quote.commission.version,
      taxProvider: quote.taxProvider,
      taxCalculationRefs: quote.tax.map((t) => t.calculationRef ?? "").filter((s) => s.length > 0),
      buyerMarket: quote.tax[0]?.buyerMarket ?? recipient.country,
      sellerMarket: recipient.country,
      amountCapturedMinor: 0,
      amountRefundedMinor: 0,
      platformFeeCollectedMinor: 0,
      platformFeeRefundedMinor: 0,
      settlement: null,
      lastSnapshot: null,
      failureReason: null,
      providerCancelOwed: false,
      payoutId: null,
      createdAt: now,
      updatedAt: now,
    };
    // The row exists BEFORE the provider is asked, under the key the provider
    // will see: a crash between the two is resumed by re-sending the same key.
    const ins = await deps.store.insertPayment(record);
    if (!ins.ok) {
      if (ins.detail === "fresh_payer_approval_required") {
        return refusal(409, ins.detail, "This payment is not covered by what was approved for this booking. Please contact support.");
      }
      const now = CHECKOUT_REFUSALS[ins.detail];
      if (now) return refusal(409, ins.detail, now);
      return ins.conflict
        ? refusal(409, "payment_in_progress", "A payment for this booking is already being set up. Please try again in a moment.")
        : READ_FAILED();
    }
  }

  const created = await deps.provider.createPaymentIntent(creationOf(record, booking.travelerId, quote.tax));
  return answerIntent(deps, record, created, quote, booking);
}

/**
 * Persist what the provider said about the intent and answer the route. `created` is the booking as it was read before a new
 * intent was asked for.
 *
 * The intent is recorded first, so that whoever cancels after that sees one it can end. Whoever cancelled before that is
 * seen by the look that follows it. Only then does the payer get the secret that pays it.
 */
export async function answerIntent(
  deps: PaymentSliceDeps,
  record: BookingPaymentRecord,
  r: PaymentResult<PaymentIntentSnapshot>,
  quote: BookingQuote,
  created?: BookingForPayment,
  look: LookAgain = lookAgain,
): Promise<SliceOutcome> {
  const now = deps.now().toISOString();
  // F10 (verifier): the booking reads `pending` only while an attempt is OPEN. A
  // declined or definitively failed create marks it `failed`; a retriable one
  // leaves it as it was (the row stays `creating` and the same key is re-sent).
  const label = async (status: "pending" | "failed"): Promise<boolean> => !created || (await deps.store.setBookingPaymentStatus(created.bookingId, status, created.paymentStatus)).ok;
  if (r.status === "ok" || r.status === "requires_action" || (r.status === "declined" && r.value)) {
    const snap = r.value as PaymentIntentSnapshot;
    const state: BookingPaymentState = r.status === "declined" ? "failed" : snap.state === "succeeded" ? "processing" : stateFromIntent(snap);
    const patch = {
      intentRef: snap.intentRef,
      intentState: snap.state,
      state: record.state === "creating" || OPEN_STATES.includes(record.state) ? state : record.state,
      failureReason: r.status === "declined" ? r.reason : null,
      ...(r.status === "declined" ? { providerCancelOwed: true } : {}),
      updatedAt: now,
    };
    const write = await deps.store.updatePaymentIfUnchanged(record.id, record, patch);
    if (!write.ok) return (created || look !== lookAgain) && write.conflict ? endUnwanted(deps, record, snap, look) : READ_FAILED();
    if (r.status === "declined") {
      const held = { ...record, ...patch };
      const cancelled = await cancelDeclinedIntent(deps, held);
      if (cancelled) {
        const closed = await deps.store.updatePaymentIfUnchanged(record.id, held, { intentState: "canceled", providerCancelOwed: false, updatedAt: now });
        if (!closed.ok) return READ_FAILED();
      }
      if (!(await label("failed"))) return READ_FAILED();
      return declineOutcome(record.id, cancelled);
    }
    const stop = await look(deps, record);
    if (stop) return stop;
    if (!(await label("pending"))) return READ_FAILED();
    return outcome(r.status === "requires_action" ? 202 : 201, {
      paymentId: record.id,
      state,
      provider: deps.provider.id,
      clientSecret: snap.clientSecret,
      nextAction: r.status === "requires_action" ? r.action.kind : state === "awaiting_payment" ? "confirm_payment" : null,
      quote: quoteBody(quote),
    });
  }
  const refused = r.status === "declined" || !r.retriable;
  if (refused && !(await label("failed"))) return READ_FAILED();
  if (r.status === "declined") {
    const write = await deps.store.updatePaymentIfUnchanged(record.id, record, { state: "failed", failureReason: r.reason, updatedAt: now });
    if (!write.ok) return READ_FAILED();
    return refusal(402, "payment_declined", "Your payment was declined. No charge was made.", { paymentId: record.id });
  }
  // A refused question about an intent that exists says nothing about its money.
  if (r.retriable || record.intentRef) return awaitingReconciliation(record.id);
  const write = await deps.store.updatePaymentIfUnchanged(record.id, record, {
    state: "failed", failureReason: `${r.status}:${r.reason}`, updatedAt: now,
  });
  if (!write.ok) return READ_FAILED();
  return r.status === "unavailable"
    ? refusal(503, "payments_unavailable", "Payments are not available right now. No charge was made.", { reason: r.reason })
    : refusal(422, "payment_failed", "The payment could not be set up. No charge was made.", { reason: r.reason });
}

/**
 * May the payer still be given this attempt? The booking and its payments as they are now: somebody may have cancelled while
 * the provider was asked, or another attempt may have taken the money. Then it is ended, and the answer says why. Null when
 * it may be paid. What cannot be read hands out nothing: the attempt is on record, and the next press goes on with it.
 */
/** How it is decided that the payer may still be given an attempt: `lookAgain`, or a supplementary charge's own rule. */
export type LookAgain = (deps: PaymentSliceDeps, record: BookingPaymentRecord) => Promise<SliceOutcome | null>;
async function lookAgain(deps: PaymentSliceDeps, record: BookingPaymentRecord): Promise<SliceOutcome | null> {
  const b = await deps.store.loadBooking(record.bookingId), all = await deps.store.listPaymentsForBooking(record.bookingId);
  const agreed = deps.agreedServiceMinor ? await deps.agreedServiceMinor(record.bookingId) : null;
  if (!b.ok || !b.value || !all.ok || (agreed && !agreed.ok)) return READ_FAILED();
  const own = all.value.find((p) => p.id === record.id);
  if (!own) return READ_FAILED();
  if (own.amountCapturedMinor > 0) return awaitingReconciliation(own.id);
  const paid = all.value.some((p) => p.id !== own.id && (p.amountCapturedMinor > 0 || PAID_STATES.includes(p.state)));
  if (payableNow(b.value) && b.value.paymentMode === "full_in_app" && !paid && !own.providerCancelOwed && OPEN_STATES.includes(own.state)) {
    // A new price and the payment row wait for each other at the booking, and no price is accepted once the row is there. So
    // the price read here, after the row, is the one that stands: the quote may be from before it.
    const booking = { ...b.value, serviceMinor: agreed?.value ?? b.value.serviceMinor };
    if (booking.serviceMinor === null) return READ_FAILED();
    return atAgreedPrice(own, booking) ? null : endSuperseded(deps, own);
  }
  return (await endOpenAttempts(deps, [own], "abandoned")).length > 0 ? END_OWED() : NOT_PAYABLE();
}

const atAgreedPrice = (p: BookingPaymentRecord, booking: BookingForPayment): boolean =>
  p.components.serviceMinor === booking.serviceMinor && p.amount.currency === booking.currency;
const PRICE_CHANGED = (): SliceOutcome => refusal(409, "price_revision_superseded", CHECKOUT_REFUSALS["price_revision_superseded"]!);
/** End an attempt at a price that is no longer agreed, and say so. */
const endSuperseded = async (deps: PaymentSliceDeps, p: BookingPaymentRecord): Promise<SliceOutcome> =>
  (await endOpenAttempts(deps, [p], "abandoned")).length > 0 ? END_OWED() : PRICE_CHANGED();
/**
 * The open attempt is at another price than this request has read. That reading can be the outdated one: a new price was
 * accepted since, and another press opened this attempt for it. So the price is read again, after the attempt was seen, and
 * the attempt is ended only when it differs from that. Either way the payer reviews the new price.
 */
async function anotherPrice(deps: PaymentSliceDeps, open: BookingPaymentRecord): Promise<SliceOutcome> {
  const b = await deps.store.loadBooking(open.bookingId), agreed = deps.agreedServiceMinor ? await deps.agreedServiceMinor(open.bookingId) : null;
  if (!b.ok || !b.value || (agreed && !agreed.ok)) return READ_FAILED();
  const booking = { ...b.value, serviceMinor: agreed?.value ?? b.value.serviceMinor };
  if (booking.serviceMinor === null) return READ_FAILED();
  return atAgreedPrice(open, booking) ? PRICE_CHANGED() : endSuperseded(deps, open);
}

/**
 * The attempt changed while its intent was made: somebody asked to end it, or a second press of the same checkout recorded
 * this intent already. One that nobody has on record is put on it, marked as owed, and ended. The payer gets nothing here.
 */
async function endUnwanted(deps: PaymentSliceDeps, record: BookingPaymentRecord, snap: PaymentIntentSnapshot, look: LookAgain): Promise<SliceOutcome> {
  for (let turn = 0; turn < 4; turn++) {
    const all = await deps.store.listPaymentsForBooking(record.bookingId), now = all.ok ? all.value.find((p) => p.id === record.id) : undefined;
    if (!now) return READ_FAILED();
    if (now.intentRef) return (now.intentRef === snap.intentRef && (await look(deps, now))) || READ_FAILED();
    const w = await deps.store.updatePaymentIfUnchanged(now.id, now, { intentRef: snap.intentRef, intentState: snap.state, providerCancelOwed: true, updatedAt: stampAfter(now.updatedAt, deps.now()) });
    if (w.ok) return (await look(deps, now)) ?? READ_FAILED();
    if (!w.conflict) return READ_FAILED();
  }
  return READ_FAILED();
}

export interface ConfirmRequest {
  readonly bookingId: string;
  readonly actorUserId: string;
  /** The provider's reference for the payer's payment method (e.g. from the provider's client SDK). */
  readonly paymentMethodRef: string;
  readonly returnUrl: string | null;
  /**
   * The caller's Idempotency-Key, already bound to their payment party by
   * lib/http.ts requireIdempotencyKey and hashed by the route. A retried request
   * re-sends the same provider key, so a double-submitted confirm is ONE confirm.
   */
  readonly requestKey?: string;
}

/** POST confirm: the payer confirms the open payment with a payment method. */
export async function confirmBookingPayment(deps: PaymentSliceDeps, req: ConfirmRequest): Promise<SliceOutcome> {
  if (!deps.paymentsOperational().operational) return UNAVAILABLE();
  if (typeof req.paymentMethodRef !== "string" || req.paymentMethodRef.trim().length === 0) {
    return refusal(400, "invalid_payload", "paymentMethodRef is required.");
  }
  const loaded = await loadForTraveller(deps, req.bookingId, req.actorUserId);
  if (isOutcome(loaded)) return loaded;
  if (loaded.booking.settlementHold) return refusal(409, "segment_settlement_review", "Payment is on hold while Finance reviews the served segment.");
  if (!payableNow(loaded.booking)) return refusal(409, "booking_not_payable", "This booking can no longer accept a payment confirmation.");
  const open = loaded.payments.find((p) => p.state === "awaiting_payment" && p.intentRef);
  // Submitted already, and its outcome is on its way.
  const submitted = open ? undefined : loaded.payments.find((p) => p.state === "processing");
  if (submitted) return awaitingReconciliation(submitted.id);
  if (!open || !open.intentRef) return refusal(409, "no_open_payment", "There is no payment waiting to be confirmed for this booking.");
  // A late capture can arrive between opening this attempt and confirming it.
  const captured = loaded.payments.find((p) => p.amountCapturedMinor > 0 || PAID_STATES.includes(p.state));
  if (captured) return awaitingReconciliation(captured.id);
  // A booking can switch to cash after checkout. Keep a submitted or
  // captured payment in reconciliation and cancel only an open attempt.
  if (loaded.booking.paymentMode !== "full_in_app") {
    return (await endOpenAttempts(deps, [open], "abandoned")).length > 0 ? END_OWED() : NOT_IN_APP();
  }
  if (loaded.booking.serviceMinor === null) return READ_FAILED();
  if (!atAgreedPrice(open, loaded.booking)) return anotherPrice(deps, open);
  // Somebody asked to end it. It is ended, and not paid.
  if (open.providerCancelOwed) return (await endOpenAttempts(deps, [open], "abandoned")).length > 0 ? END_OWED() : refusal(409, "no_open_payment", "There is no payment waiting to be confirmed for this booking.");
  if (deps.clearFirstCapture) {
    const cleared = await deps.clearFirstCapture(open.id, req.actorUserId);
    if (!cleared.ok) return READ_FAILED();
    if ("refused" in cleared.value) {
      // What may no longer be paid is ended now, and not only when somebody opens the next one.
      const all = await deps.store.listPaymentsForBooking(open.bookingId);
      if (!all.ok) return READ_FAILED();
      const why = cleared.value.refused, said = CHECKOUT_REFUSALS[why];
      return (await settleOwedCancels(deps, all.value)) ?? (said ? refusal(409, why, said) : READ_FAILED());
    }
    if (cleared.value.cleared !== open.id) return READ_FAILED();
  }
  return confirmAttempt(deps, open, req, () => deps.store.setBookingPaymentStatus(open.bookingId, "failed", loaded.booking.paymentStatus), !!deps.clearFirstCapture);
}

/** Ask the provider to confirm this attempt, and answer the payer. `declined` says so on the booking, where that is due. */
export async function confirmAttempt(
  deps: PaymentSliceDeps,
  open: BookingPaymentRecord,
  req: Pick<ConfirmRequest, "paymentMethodRef" | "returnUrl" | "requestKey">,
  declined: () => Promise<{ readonly ok: boolean }>,
  /** The last check was passed, and only here does the payer get the secret: also that of a bank check they had left. */
  cleared = false,
): Promise<SliceOutcome> {
  if (!open.intentRef) return READ_FAILED();
  const r = await deps.provider.confirmPaymentIntent({
    idempotencyKey: `${open.idempotencyKey}:confirm:${req.requestKey ?? req.paymentMethodRef}`,
    intent: intentHandle({ intentRef: open.intentRef, chargeModel: open.chargeModel, recipientRef: open.recipientRef }),
    paymentMethodRef: req.paymentMethodRef,
    returnUrl: req.returnUrl,
  });
  const now = deps.now().toISOString();
  if (r.status === "ok" || r.status === "requires_action") {
    // NOT 'succeeded' here, even if the snapshot says so: money is recognised by the signed webhook only.
    const snap = r.value;
    const state: BookingPaymentState = snap.state === "succeeded" ? "processing" : stateFromIntent(snap);
    const w = await deps.store.updatePaymentIfUnchanged(open.id, open, { intentState: snap.state, state, updatedAt: now });
    if (!w.ok) return READ_FAILED();
    return outcome(r.status === "requires_action" ? 202 : 200, {
      paymentId: open.id,
      state,
      nextAction: r.status === "requires_action" ? r.action.kind : null,
      clientSecret: r.status === "requires_action" ? snap.clientSecret : null,
      message: "Payment submitted. Your booking is marked paid when the payment provider confirms it.",
    });
  }
  if (r.status === "declined") {
    const cancelled = await cancelDeclinedIntent(deps, open); const w = await deps.store.updatePaymentIfUnchanged(open.id, open, { state: "failed", failureReason: r.reason, intentState: cancelled ? "canceled" : (r.value?.state ?? open.intentState), providerCancelOwed: !cancelled, updatedAt: now });
    if (!w.ok) return READ_FAILED();
    if (!(await declined()).ok) return READ_FAILED();
    return declineOutcome(open.id, cancelled);
  }
  if (r.retriable) return awaitingReconciliation(open.id);
  // Refused, and an earlier press may have gone through with its answer lost: only the intent says that nothing was charged.
  const intent = await deps.provider.getPaymentIntent(intentHandle({ intentRef: open.intentRef, chargeModel: open.chargeModel, recipientRef: open.recipientRef }));
  // The payer has done their part, and the event is still on its way. Kept, so that a price decided now is seen to come after it.
  if (intent.status === "ok" && SUBMITTED_INTENT.includes(intent.value.state)) await deps.store.updatePaymentIfUnchanged(open.id, open, { intentState: intent.value.state, state: "processing", updatedAt: now });
  if (intent.status !== "ok" || intent.value.amountCapturedMinor > 0 || !UNPAID_INTENT.includes(intent.value.state)) return awaitingReconciliation(open.id);
  // The payer left while their bank was asking, and came back: that check goes on. A new one cannot be started beside it.
  if (cleared && intent.value.state === "requires_action") {
    const w = await deps.store.updatePaymentIfUnchanged(open.id, open, { intentState: "requires_action", state: "awaiting_payment", updatedAt: now });
    if (!w.ok) return READ_FAILED();
    return outcome(202, { paymentId: open.id, state: "awaiting_payment", nextAction: "payer_authentication", clientSecret: intent.value.clientSecret,
      message: "Your bank still has to confirm the payment you started earlier, with the card you used then. A card you chose now is not used." });
  }
  return r.status === "unavailable"
    ? refusal(503, "payments_unavailable", "Payments are not available right now. No charge was made.", { reason: r.reason })
    : refusal(422, "payment_failed", "The payment could not be confirmed. No charge was made.", { reason: r.reason });
}

/** The intent waits for the payer: nothing was charged, and nothing is under way. */
const SUBMITTED_INTENT: readonly PaymentIntentState[] = ["succeeded", "processing", "requires_capture"];
const UNPAID_INTENT: readonly PaymentIntentState[] = ["requires_payment_method", "requires_confirmation", "requires_action"];

// ── Step 5(b): a declined attempt's intent is cancelled through the contract ──
// A declined confirmation leaves the provider's intent open
// (requires_payment_method), so the payer's card form could still complete it
// later against an attempt this slice has marked failed. It is cancelled here,
// reason "abandoned", under a new key each time (openAttempts.ts). A cancel that
// does not go through is recorded
// on the row (provider_cancel_owed, 3931) and retried by the next checkout for
// the booking, which opens no new intent while one is still owed: at most one
// open intent per booking.

function declineOutcome(paymentId: string, cancelled: boolean): SliceOutcome {
  const message = cancelled
    ? "Your payment was declined. You can try another payment method."
    : "Your payment method was declined. The provider is checking the earlier attempt. Check this booking before trying another payment.";
  return refusal(402, "payment_declined", message, { paymentId });
}

/** Only a confirmed, uncaptured cancellation makes a replacement intent safe. */
const cancelDeclinedIntent = async (deps: PaymentSliceDeps, p: Pick<BookingPaymentRecord, "idempotencyKey" | "intentRef" | "chargeModel" | "recipientRef">): Promise<boolean> =>
  (await endAttempt(deps, p, "abandoned")).ended;

/**
 * End every attempt that is over here and still open at the provider; a refusal while one is, else null. That is an owed
 * cancellation, and a failed attempt recorded before one was owed for it (webhookProcessor.ts).
 */
export async function settleOwedCancels(deps: PaymentSliceDeps, payments: readonly BookingPaymentRecord[]): Promise<SliceOutcome | null> {
  for (const read of payments) {
    if (!read.providerCancelOwed && !(read.state === "failed" && mayStillBeTaken(read))) continue;
    const p = await withIntent(deps, read);
    if (!(await cancelDeclinedIntent(deps, p))) return END_OWED();
    // One that was still open is over now. A failed one stays `failed`.
    const w = await deps.store.updatePaymentIfUnchanged(p.id, p, { ...(OPEN_STATES.includes(p.state) && { state: "canceled" as const }), providerCancelOwed: false, intentState: "canceled", updatedAt: stampAfter(p.updatedAt, deps.now()) });
    if (!w.ok) return READ_FAILED();
  }
  return null;
}

// ── Only a FULL IN-APP booking is charged in the app (found in Step 6) ───────
// A `deposit_plus_cash` booking's agreed terms put part of the price — or, with
// #603's deposit switch off, all of it — in cash with the buddy
// (cash_balance_usd). Charging its `total_usd` in the app would take the money
// twice. OD-PAY-3 rules out a deposit in the first release, so nothing but
// 'full_in_app' is charged; anything else is refused before a provider is asked.
function NOT_IN_APP(): SliceOutcome {
  return refusal(409, "payment_not_in_app", CHECKOUT_REFUSALS["payment_not_in_app"]!);
}
