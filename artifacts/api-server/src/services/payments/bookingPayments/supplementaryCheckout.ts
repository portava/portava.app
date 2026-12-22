/**
 * The further payment that a traveller still owes after agreed price changes.
 *
 * Finance says how much, and for which change. The traveller authorizes exactly that, with the total they were shown. The
 * database compares the two with the latest agreed change (fixtures/bookingSupplementaryCaptureProposal.sql), and asks
 * again directly before the provider is told to confirm, because the provider captures by itself after that. Nothing the
 * caller sends says what is owed, and nothing here works it out.
 *
 * DRAFT. The tables and functions behind SupplementPort are proposed and not installed, and no route calls this.
 */
import { randomUUID } from "node:crypto";

import { logger } from "../../../lib/logger.js";
import { selectChargeModel } from "../PaymentProvider.js";
import {
  answerIntent, awaitingReconciliation, buildQuote, confirmAttempt, END_OWED, isOutcome, isQuote, isRecipient, loadForTraveller, NOT_PAYABLE, OPEN_STATES,
  payableNow, quoteBody, READ_FAILED, readyRecipient, settleOwedCancels, UNAVAILABLE, type ConfirmRequest, type LookAgain,
} from "./checkout.js";
import type { BookingQuote } from "./bookingQuote.js";
import { outcome, refusal, stampAfter, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import type { BookingForPayment, BookingPaymentRecord, Read, RecipientRecord, Write } from "./model.js";
import { creationOf, endOpenAttempts, mayStillBeTaken } from "./openAttempts.js";

export type Answer<T> = Read<T | { readonly refused: string }>;
export interface SupplementDue {
  /** Finance's obligation. The traveller's authorization names it. */
  readonly obligation: string;
  /** Without tax. */
  readonly serviceMinor: number;
  readonly currency: string;
  /** The traveller's authorization, once given, and the total it was given for. */
  readonly charge: string | null;
  readonly totalMinor: number | null;
  /** The attempt of this charge that may still be taken. */
  readonly openPayment: string | null;
}
export interface SupplementPort {
  /** What is due for this change, or why nothing can be paid. It may mark an attempt with old figures to be ended. */
  due(bookingId: string, actorUserId: string, changeId: string): Promise<Answer<SupplementDue>>;
  /** The traveller authorizes these figures. The same figures again give the same authorization; other figures a new one. */
  authorize(bookingId: string, actorUserId: string, changeId: string, agreed: { readonly obligation: string; readonly serviceMinor: number; readonly totalMinor: number; readonly currency: string }): Promise<Answer<SupplementDue>>;
  insert(rec: BookingPaymentRecord, charge: string): Promise<Write>;
  /** The last check before the provider may take the money. */
  clear(paymentId: string, actorUserId: string): Promise<Answer<{ readonly cleared: string }>>;
  /** The next attempts after this one that are extra charges or are to be ended. Asked again, each may be marked now. `owed` is null where that failed. */
  toEnd(after: string | null, limit?: number): Promise<Read<readonly { readonly paymentId: string; readonly bookingId: string; readonly owed: boolean | null }[]>>;
}

const MESSAGES: Readonly<Record<string, string>> = {
  price_revision_not_found: "We couldn't find this price change.",
  price_revision_not_accepted: "This price change has not been accepted, so there is nothing to pay for it.",
  price_revision_not_authorized: "The traveller on this booking has to accept the price change first.",
  price_revision_under_review: "The price is being changed again. Please answer the latest change first.",
  price_revision_superseded: "A later price change has replaced this one. Please review the latest price.",
  booking_not_payable: "This booking can't be paid for in its current state.",
  original_payment_not_settled: "The first payment for this booking has to be complete before anything is added.",
  duplicate_capture_unresolved: "A payment for this booking is being checked. Nothing more can be paid until that is done.",
  earlier_payment_outcome_required: "An earlier payment for this booking is still being checked. Please try again in a moment.",
  supplementary_charge_paid: "This price change has already been paid for.",
  nothing_outstanding: "There is nothing more to pay for this booking.",
  refund_with_finance: "There is nothing more to pay. Money for this booking goes back to you.",
  refund_not_settled: "Money for this booking is still on its way back to you. The rest can be paid once that has arrived.",
  finance_obligation_required: "The amount still to pay is being worked out. Please try again in a moment.",
  finance_obligation_stale: "The amount still to pay is being worked out again. Please try again in a moment.",
  finance_obligation_invalid: "The amount still to pay is being checked. Please contact support. No charge was made.",
  supplementary_charge_changed: "The amount to pay changed. Please contact support. No charge was made.",
  trail_booking_price_changed: "The price of a booking on a Trail can't be paid after a change yet. Please contact support. No charge was made.",
  fresh_payer_approval_required: "This payment is not covered by what was approved for this booking. Please contact support.",
  no_open_payment: "There is no payment waiting to be confirmed for this price change.",
};
const refused = (why: string): SliceOutcome =>
  MESSAGES[why] === undefined ? READ_FAILED() : refusal(why === "price_revision_not_found" ? 404 : 409, why, `${MESSAGES[why]}`);

export interface SupplementRequest {
  readonly bookingId: string;
  readonly changeId: string;
  readonly actorUserId: string;
}

/** What the traveller is shown before they authorize it: the obligation, every line and the total. */
export async function quoteSupplement(deps: PaymentSliceDeps, port: SupplementPort, req: SupplementRequest): Promise<SliceOutcome> {
  if (!deps.paymentsOperational().operational) return UNAVAILABLE();
  const loaded = await loadForTraveller(deps, req.bookingId, req.actorUserId);
  if (isOutcome(loaded)) return loaded;
  const priced = await price(deps, port, req, loaded.booking);
  return isOutcomeOf(priced) ? priced : outcome(200, { obligationId: priced.due.obligation, quote: quoteBody(priced.quote) });
}

/**
 * What is due now. An attempt that may no longer be paid is ended at the provider first, whoever asks: otherwise it would stay
 * payable, and nothing else could be shown or opened beside it. What the provider does not end is the answer.
 */
async function askWhatIsDue(deps: PaymentSliceDeps, port: SupplementPort, req: SupplementRequest): Promise<SliceOutcome | SupplementDue> {
  for (let turn = 1; ; turn++) {
    const asked = await port.due(req.bookingId, req.actorUserId, req.changeId);
    if (!asked.ok) return READ_FAILED();
    if (!("refused" in asked.value)) return asked.value;
    const all = await deps.store.listPaymentsForBooking(req.bookingId);
    if (!all.ok) return READ_FAILED();
    const owed = await settleOwedCancels(deps, all.value);
    if (owed) return owed;
    const ended = all.value.some((p) => p.providerCancelOwed || (p.state === "failed" && mayStillBeTaken(p)));
    if (!ended || turn === 3) return refused(asked.value.refused);
  }
}

interface Priced { readonly due: SupplementDue; readonly recipient: RecipientRecord; readonly quote: BookingQuote }
const isOutcomeOf = (v: SliceOutcome | Priced | SupplementDue): v is SliceOutcome => "httpStatus" in v;
async function price(deps: PaymentSliceDeps, port: SupplementPort, req: SupplementRequest, booking: BookingForPayment): Promise<SliceOutcome | Priced> {
  if (booking.paymentMode !== "full_in_app") return NOT_PAYABLE();
  const asked = await askWhatIsDue(deps, port, req);
  if (isOutcomeOf(asked)) return asked;
  const due = asked, recipient = await readyRecipient(deps, booking);
  if (!isRecipient(recipient)) return recipient;
  const quote = await buildQuote(deps, { ...booking, serviceMinor: due.serviceMinor, currency: due.currency, reviewedTipMinor: 0 }, recipient, 0);
  return isQuote(quote) ? { due, recipient, quote } : quote;
}

/**
 * As below, without the provider's client secret: with it the payer's card form could take the money past the last check
 * (`clear`). They pay through confirmSupplementaryPayment, and get the secret there when their bank asks for something.
 */
export async function startSupplementaryCheckout(...args: Parameters<typeof openSupplement>): Promise<SliceOutcome> {
  const r = await openSupplement(...args);
  return "clientSecret" in r.body ? { ...r, body: { ...r.body, clientSecret: null } } : r;
}

/**
 * The traveller authorizes the amount they were shown, and the payment for it is created or resumed. `obligationId` and
 * `expectedTotalMinor` are what they agreed to: other figures here or at Finance refuse it, and nothing is charged.
 */
async function openSupplement(deps: PaymentSliceDeps, port: SupplementPort, req: SupplementRequest & { readonly obligationId: string; readonly expectedTotalMinor: number }): Promise<SliceOutcome> {
  if (!deps.paymentsOperational().operational) return UNAVAILABLE();
  const loaded = await loadForTraveller(deps, req.bookingId, req.actorUserId);
  if (isOutcome(loaded)) return loaded;
  const { booking } = loaded;
  // An attempt at an earlier price is ended at the provider before anything else is opened, also when nothing can be paid.
  const owed = await settleOwedCancels(deps, loaded.payments);
  if (!payableNow(booking)) return NOT_PAYABLE();
  if (owed) return owed;
  const parties = await deps.bookingParties(booking);
  if (!parties.allowed) return refusal(parties.httpStatus, parties.code, parties.message, { side: parties.side });
  const priced = await price(deps, port, req, booking);
  if (isOutcomeOf(priced)) return priced;
  const { recipient, quote } = priced;
  if (req.obligationId !== priced.due.obligation || req.expectedTotalMinor !== quote.amount.amountMinor) {
    return refusal(422, "quote_changed", "The price changed since it was shown. Please review the new total. No charge was made.", { obligationId: priced.due.obligation, quote: quoteBody(quote) });
  }
  const model = selectChargeModel(deps.provider.capabilities(), deps.provider.marketSupport({ recipientCountry: recipient.country, presentmentCurrency: quote.amount.currency }), "refuse");
  if (!model.ok) return refusal(503, "payments_unavailable", "In-app payment isn't available for this Buddy's country yet. No charge was made.", { reason: model.reason });

  const agreed = await port.authorize(req.bookingId, req.actorUserId, req.changeId,
    { obligation: req.obligationId, serviceMinor: quote.components.serviceMinor, totalMinor: req.expectedTotalMinor, currency: quote.amount.currency });
  if (!agreed.ok) return READ_FAILED();
  if ("refused" in agreed.value) return refused(agreed.value.refused);
  const charge = agreed.value;
  if (charge.charge === null || charge.obligation !== req.obligationId ||
      charge.totalMinor !== req.expectedTotalMinor || charge.serviceMinor !== quote.components.serviceMinor ||
      charge.currency !== quote.amount.currency) return READ_FAILED();

  const current = await deps.store.listPaymentsForBooking(req.bookingId);
  if (!current.ok) return READ_FAILED();
  const look: LookAgain = (d, record) => mayStillBePaid(d, port, req, record);
  const open = charge.openPayment === null ? undefined : current.value.find((p) => p.id === charge.openPayment);
  if (charge.openPayment !== null && !open) return READ_FAILED();
  if (open) {
    if (!OPEN_STATES.includes(open.state)) return awaitingReconciliation(open.id);
    if (open.amount.amountMinor !== quote.amount.amountMinor || open.recipientPartyId !== recipient.partyId || open.components.serviceMinor !== quote.components.serviceMinor) return refused("supplementary_charge_changed");
    if (open.intentRef) {
      const intent = await deps.provider.getPaymentIntent({ intentRef: open.intentRef, chargeModel: open.chargeModel, recipientRef: open.recipientRef });
      if (intent.status === "ok" && intent.value.state === "canceled" && intent.value.amountCapturedMinor === 0) {
        const over = await deps.store.updatePaymentIfUnchanged(open.id, open, { state: "canceled", intentState: "canceled", updatedAt: stampAfter(open.updatedAt, deps.now()) });
        return over.ok ? openSupplement(deps, port, req) : READ_FAILED();
      }
      return answerIntent(deps, open, intent, quote, undefined, look);
    }
    return answerIntent(deps, open, await deps.provider.createPaymentIntent(creationOf(open, booking.travelerId, quote.tax)), quote, undefined, look);
  }

  const attemptNo = current.value.length + 1, now = deps.now().toISOString();
  const record: BookingPaymentRecord = {
    id: deps.newId(), bookingId: req.bookingId, attemptNo, provider: deps.provider.id,
    idempotencyKey: `rab-supplement:${charge.charge}:${attemptNo}`,
    intentRef: null, recipientRef: recipient.recipientRef, recipientPartyId: recipient.partyId, chargeModel: model.chargeModel,
    state: "creating", intentState: null, amount: quote.amount, components: quote.components, platformFee: quote.platformFee,
    commissionBps: quote.commission.bps, commissionRuleVersion: quote.commission.version, taxProvider: quote.taxProvider,
    taxCalculationRefs: quote.tax.map((t) => t.calculationRef ?? "").filter((s) => s.length > 0),
    buyerMarket: quote.tax[0]?.buyerMarket ?? recipient.country, sellerMarket: recipient.country,
    amountCapturedMinor: 0, amountRefundedMinor: 0, platformFeeCollectedMinor: 0, platformFeeRefundedMinor: 0,
    settlement: null, lastSnapshot: null, failureReason: null, providerCancelOwed: false, payoutId: null, createdAt: now, updatedAt: now,
  };
  const ins = await port.insert(record, charge.charge);
  if (!ins.ok) {
    if (ins.conflict) return refusal(409, "payment_in_progress", "A payment for this price change is already being set up. Please try again in a moment.");
    return refused(ins.detail);
  }
  return answerIntent(deps, record, await deps.provider.createPaymentIntent(creationOf(record, booking.travelerId, quote.tax)), quote, undefined, look);
}

/** Null when the payer may be given this attempt. Otherwise it is ended, and the answer says why. */
async function mayStillBePaid(deps: PaymentSliceDeps, port: SupplementPort, req: SupplementRequest, record: BookingPaymentRecord): Promise<SliceOutcome | null> {
  const again = await port.due(req.bookingId, req.actorUserId, req.changeId), all = await deps.store.listPaymentsForBooking(req.bookingId);
  if (!again.ok || !all.ok) return READ_FAILED();
  const own = all.value.find((p) => p.id === record.id);
  if (!own) return READ_FAILED();
  if (own.amountCapturedMinor > 0) return awaitingReconciliation(own.id);
  if (!("refused" in again.value) && again.value.openPayment === own.id && !own.providerCancelOwed && OPEN_STATES.includes(own.state)) return null;
  if ((await endOpenAttempts(deps, [own], "abandoned")).length > 0) return END_OWED();
  return refused("refused" in again.value ? again.value.refused : "no_open_payment");
}

/** The payer confirms this payment. The booking keeps its own payment status: it was paid, and stays paid when this fails. */
export async function confirmSupplementaryPayment(deps: PaymentSliceDeps, port: SupplementPort, req: ConfirmRequest & { readonly changeId: string }): Promise<SliceOutcome> {
  if (!deps.paymentsOperational().operational) return UNAVAILABLE();
  if (typeof req.paymentMethodRef !== "string" || req.paymentMethodRef.trim().length === 0) return refusal(400, "invalid_payload", "paymentMethodRef is required.");
  const loaded = await loadForTraveller(deps, req.bookingId, req.actorUserId);
  if (isOutcome(loaded)) return loaded;
  const asked = await askWhatIsDue(deps, port, req);
  if (isOutcomeOf(asked)) return asked;
  const open = loaded.payments.find((p) => p.id === asked.openPayment);
  if (!open) {
    // What may no longer be paid is ended now, and not only when somebody opens the next one.
    const owed = await settleOwedCancels(deps, loaded.payments);
    return owed ?? refused("no_open_payment");
  }
  if (asked.charge === null ||
      asked.totalMinor !== open.amount.amountMinor || asked.serviceMinor !== open.components.serviceMinor ||
      asked.currency !== open.amount.currency) return READ_FAILED();
  if (open.state === "processing") return awaitingReconciliation(open.id);
  const cleared = await port.clear(open.id, req.actorUserId);
  if (!cleared.ok) return READ_FAILED();
  if ("refused" in cleared.value) return refused(cleared.value.refused);
  if (cleared.value.cleared !== open.id) return READ_FAILED();
  return confirmAttempt(deps, open, req, async () => ({ ok: true }), true);
}

/** Where the last sweep stopped, so that attempts which cannot be ended never stand in front of the others. A restart begins at any place. */
let sweptTo: string | null = randomUUID();
/** As many as rab_attempts_to_end answers at once. */
const PAGE = 20;

/**
 * End at the provider what may no longer be paid, without waiting for the traveller to come back: an extra charge after a later
 * price, a refund that became owed, or Finance's new answer, and any attempt whose end is owed. Until then it could be paid,
 * and it holds the start of the service up. For the sweeper; one that does not end is left for the next time. Returns how many
 * bookings are clear now.
 */
export async function endSupersededAttempts(deps: PaymentSliceDeps, port: SupplementPort, until = Date.now() + 60_000): Promise<number> {
  const seen = new Set<string>();
  const start = sweptTo;
  let ended = 0, wrapped = start === null, singly = 0;
  for (;;) {
    if (Date.now() >= until) return ended;
    const page = await (singly > 0 ? port.toEnd(sweptTo, 1) : port.toEnd(sweptTo));
    if (!page.ok) {
      logger.warn({ detail: page.detail }, "payment attempts to be ended could not be read");
      // One by one, so that those in front of the one that fails are reached. That one could fail every time, in front of all
      // the others, and its id is not known: the next sweep starts somewhere else.
      if (singly === 0) { singly = PAGE; continue; }
      sweptTo = randomUUID();
      return ended;
    }
    if (singly > 0) singly--;
    for (const row of page.value) {
      if (wrapped && start !== null && row.paymentId > start) { sweptTo = null; return ended; } // once around
      if (row.owed === null) logger.warn({ bookingId: row.bookingId }, "an open payment attempt could not be checked and awaits the next try");
      if (row.owed && !seen.has(row.bookingId)) {
        if (Date.now() >= until) return ended;
        seen.add(row.bookingId);
        try {
          const all = await deps.store.listPaymentsForBooking(row.bookingId);
          if (all.ok && (await settleOwedCancels(deps, all.value)) === null) ended++;
          else logger.warn({ bookingId: row.bookingId }, "a payment attempt could not be ended and awaits the next try");
        } catch (err) { logger.warn({ err, bookingId: row.bookingId }, "a payment attempt could not be ended and awaits the next try"); }
      }
      sweptTo = row.paymentId;
    }
    if (page.value.length > 0) continue;
    sweptTo = null;
    if (wrapped) return ended;
    wrapped = true;
  }
}
