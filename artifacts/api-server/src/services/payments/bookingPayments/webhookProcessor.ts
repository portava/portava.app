/**
 * webhookProcessor — the one place money is RECOGNISED: a signature-verified
 * provider event is booked to the ledger, then reflected on the payment, the
 * refund, the recipient or the payout, then on the booking.
 *
 * `09` §7 / §10 (hash-verified spec): signed webhook verification, idempotency
 * keys. The provider delivers at least once, late, out of order and concurrently;
 * ANY order and number of deliveries end in the same books, and (step 5 is a
 * compare-and-set, verifier F1) in the same payment row and booking projection.
 *
 * ── THE ORDER OF OPERATIONS, AND WHY ────────────────────────────────────────
 *   1. verify the signature over the RAW body, parse, refuse live mode
 *      (PaymentProvider.verifyAndParseWebhook — the provider's own check)
 *   2. record the event id; if it was already PROCESSED, answer 200 duplicate
 *   3. decide stale vs new against the stored snapshot with the SAME ordering
 *      rule as paymentEventFold.ts (a later instant wins; equal instants are
 *      ordered by the counters that only grow)
 *   4. post the ledger postings the counter change implies — idempotent by key
 *   5. write the new snapshot and state; then the booking's payment_status
 *   6. mark the event processed — LAST
 * A failure at 2–6 answers 503 and marks nothing, so the provider re-delivers
 * and every step re-runs; steps 4–5 are idempotent, so a re-run converges. The
 * ledger is booked BEFORE the state changes: a booking never reads as paid on
 * money the books do not hold (`09` §2: the ledger is the source of truth).
 *
 * ── WHAT EACH ANSWER MEANS TO THE PROVIDER ──────────────────────────────────
 *   200  processed (applied / duplicate / stale / ignored) — do not retry
 *   400  signature invalid or body unreadable — retrying the same bytes is futile
 *   409  a verified LIVE-mode event while live is not allowed — a configuration
 *        fault this deployment refuses; not booked
 *   503  could not be processed now (store or ledger unavailable) — retry
 */
import {
  type DisputeSnapshot,
  type PaymentIntentSnapshot,
  type PaymentWebhookBody,
  type PaymentWebhookEvent,
  type PayoutSnapshot,
  type RefundSnapshot,
  type WebhookDelivery,
} from "../PaymentProvider.js";
import { applyPaymentEvent, emptyPaymentEventState } from "../paymentEventFold.js";
import { outcome, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import { stateFromIntent } from "./checkout.js";
import {
  planChargebackPosting,
  planPaymentPostings,
  planPayoutPaidPosting,
  planProviderFeePosting,
  planPayoutReturnedPosting,
  type LedgerPosting,
} from "./ledgerPostings.js";
import type { BookingPaymentRecord, MonthlyPayoutState, WebhookEventOutcome } from "./model.js";

const RETRY = (why: string): SliceOutcome => outcome(503, { error: "retry_later", detail: why });

/**
 * Would `incoming` replace `held` under the fold's ordering rule? Asks
 * paymentEventFold.ts itself — seed it with the held snapshot, apply the
 * incoming one, read the outcome — so the two can never disagree about "stale".
 */
function isNewer(held: PaymentWebhookBody | null, incoming: PaymentWebhookBody, updatedAt: (b: PaymentWebhookBody) => string): boolean {
  if (held === null) return true;
  const event = (id: string, body: PaymentWebhookBody): PaymentWebhookEvent => ({
    provider: "fold", providerEventId: id, endpoint: "platform", providerEventType: "fold", livemode: false,
    occurredAt: updatedAt(body), accountRef: null, body,
  });
  const seeded = applyPaymentEvent(emptyPaymentEventState(), event("held", held)).state;
  return applyPaymentEvent(seeded, event("incoming", incoming)).outcome === "applied";
}

const intentBody = (s: PaymentIntentSnapshot | null): PaymentWebhookBody | null => (s ? { kind: "payment_intent", intent: s } : null);
const refundBody = (s: RefundSnapshot | null): PaymentWebhookBody | null => (s ? { kind: "refund", refund: s } : null);
const payoutBody = (s: PayoutSnapshot | null): PaymentWebhookBody | null => (s ? { kind: "payout", payout: s } : null);
const bodyTime = (b: PaymentWebhookBody): string => {
  switch (b.kind) {
    case "payment_intent": return b.intent.updatedAt;
    case "refund": return b.refund.updatedAt;
    case "recipient": return b.recipient.updatedAt;
    case "payout": return b.payout.updatedAt;
    case "dispute": return b.dispute.updatedAt;
    default: return "";
  }
};

async function postAll(deps: PaymentSliceDeps, postings: readonly LedgerPosting[]): Promise<string | null> {
  for (const p of postings) {
    const r = await deps.ledger.post(p);
    if (!r.ok) return `${r.reason}: ${r.detail}`;
  }
  return null;
}

function bookingStatusFor(state: string): "pending" | "captured" | "partial" | "refunded" | "failed" | null {
  switch (state) {
    case "succeeded": return "captured";
    case "partially_refunded": return "partial";
    case "refunded": return "refunded";
    case "failed":
    case "canceled": return "failed";
    case "awaiting_payment":
    case "processing": return "pending";
    default: return null; // disputed / reversed keep the last money status; the payment row carries the dispute
  }
}

/**
 * Two deliveries for ONE intent can be processed at the same time (verifier F1).
 * Each read-decide-write below is a compare-and-set on what it read; a delivery
 * whose write finds the row changed re-reads and decides again (a stale one then
 * takes the `stale` path, which re-asserts the booking from the CURRENT row). A
 * booking projection written from a row that has since changed is re-asserted.
 * Bounded; past the bound the provider retries (503).
 */
const CAS_MISS = Symbol("cas_miss");
const CAS_ATTEMPTS = 4;

async function applyIntent(deps: PaymentSliceDeps, snap: PaymentIntentSnapshot, occurredAt: string, eventId: string): Promise<WebhookEventOutcome | string> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const r = await applyIntentOnce(deps, snap, occurredAt, eventId);
    if (r !== CAS_MISS) return r;
  }
  return "payment changed concurrently on every attempt";
}

/** The booking's payment_status from the payment row as it stands; CAS_MISS when the row moved underneath. */
async function projectBooking(deps: PaymentSliceDeps, payment: BookingPaymentRecord): Promise<string | null | typeof CAS_MISS> {
  const fullyRefunded = payment.amountCapturedMinor > 0 && payment.amountRefundedMinor >= payment.amountCapturedMinor;
  const bs = payment.state === "disputed" && fullyRefunded ? "refunded" : bookingStatusFor(payment.state);
  if (!bs) return null;
  const b = await deps.store.setBookingPaymentStatus(payment.bookingId, bs);
  if (!b.ok) return "booking payment_status write failed";
  const again = await deps.store.findPaymentByIntent(deps.provider.id, payment.intentRef ?? "");
  if (!again.ok) return "store unreadable";
  if (again.value && !sameInstant(again.value.updatedAt, payment.updatedAt)) return CAS_MISS; // another delivery wrote the row after we read it (compared as INSTANTS: PostgREST answers "+00:00", JS writes "Z" — verifier NEW-1)
  return null;
}

async function applyIntentOnce(deps: PaymentSliceDeps, snap: PaymentIntentSnapshot, occurredAt: string, eventId: string): Promise<WebhookEventOutcome | string | typeof CAS_MISS> {
  const found = await deps.store.findPaymentByIntent(deps.provider.id, snap.intentRef);
  if (!found.ok) return "store unreadable";
  const payment = found.value;
  if (!payment) return "ignored"; // an intent this platform did not create through this slice
  if (snap.amount.amountMinor !== payment.amount.amountMinor || snap.amount.currency !== payment.amount.currency) {
    return "provider reported a different original amount for this intent; refusing to book it";
  }
  if (!isNewer(intentBody(payment.lastSnapshot), { kind: "payment_intent", intent: snap }, bodyTime)) {
    // Stale or a re-delivery of what is already applied. Re-assert the booking's
    // projection from the CURRENT payment state: if an earlier delivery wrote the
    // payment and then failed on the booking, this is what completes it.
    const projected = await projectBooking(deps, payment);
    if (projected !== null) return projected;
    return "stale";
  }

  const prev = {
    capturedMinor: payment.amountCapturedMinor,
    refundedMinor: payment.amountRefundedMinor,
    feeCollectedMinor: payment.platformFeeCollectedMinor,
    feeRefundedMinor: payment.platformFeeRefundedMinor,
  };
  const next = {
    capturedMinor: snap.amountCapturedMinor,
    refundedMinor: snap.amountRefundedMinor,
    feeCollectedMinor: snap.platformFeeCollectedMinor,
    feeRefundedMinor: snap.platformFeeRefundedMinor,
  };
  const feeOf = (st: PaymentIntentSnapshot["settlement"]): number =>
    st?.providerFee && st.providerFee.paidBy === "recipient" && st.providerFee.amount.currency === payment.amount.currency ? st.providerFee.amount.amountMinor : 0;
  const providerFee = planProviderFeePosting(payment, feeOf(payment.settlement), feeOf(snap.settlement ?? payment.settlement), occurredAt);
  let allocationEvent: string | undefined;
  let holdCommission = false;
  if (prev.capturedMinor !== next.capturedMinor || prev.refundedMinor !== next.refundedMinor ||
      prev.feeCollectedMinor !== next.feeCollectedMinor || prev.feeRefundedMinor !== next.feeRefundedMinor) {
    const version = await deps.store.bookingAllocationVersion(payment.bookingId);
    if (!version.ok) return "booking allocation version unavailable";
    if (version.value === 2) {
      allocationEvent = eventId;
      const held = await deps.store.holdsBookingCommission(payment.bookingId);
      if (!held.ok) return "booking commission terms unavailable";
      holdCommission = held.value;
      if (holdCommission && (snap.livemode || snap.recipientRef !== payment.recipientRef || payment.platformFee.payerFeeMinor !== 0)) {
        return "commission capture account or booked terms differ";
      }
    }
  }
  const failure = await postAll(deps, [...planPaymentPostings(payment, prev, next, occurredAt, allocationEvent, holdCommission), ...(providerFee ? [providerFee] : [])]);
  if (failure) return failure;

  let state = stateFromIntent(snap);
  if (payment.state === "disputed" || payment.state === "reversed") state = payment.state; // a dispute outranks the money status
  else if ((payment.state === "failed" || payment.state === "canceled") && snap.amountCapturedMinor === 0) state = payment.state; // an ended attempt is not reopened by a late event; only captured money would
  // A payment method that was SUBMITTED (confirmed, or sent to authenticate) and
  // is now wanted again failed: that attempt is `failed`, explicitly. An intent
  // that was never submitted shows the same provider state, so the record's own
  // history decides, not the snapshot alone.
  else if (snap.state === "requires_payment_method" && (payment.state === "processing" || payment.intentState === "requires_action")) state = "failed";
  // A `requires_confirmation` snapshot predates any confirmation: it never moves a submitted payment backwards.
  else if (snap.state === "requires_confirmation" && payment.state === "processing") state = "processing";
  const nowIso = deps.now().toISOString();
  const updatedAt = Date.parse(nowIso) > Date.parse(payment.updatedAt) ? nowIso : new Date(Date.parse(payment.updatedAt) + 1).toISOString(); // strictly after what was read (as instants, NEW-1), so the next compare-and-set sees this write
  const w = await deps.store.updatePaymentIfUnchanged(payment.id, payment, {
    intentState: snap.state,
    state,
    amountCapturedMinor: next.capturedMinor,
    amountRefundedMinor: next.refundedMinor,
    platformFeeCollectedMinor: next.feeCollectedMinor,
    platformFeeRefundedMinor: next.feeRefundedMinor,
    settlement: snap.settlement ?? payment.settlement,
    lastSnapshot: snap,
    failureReason: state === "failed" ? "payment_failed_after_confirmation" : payment.failureReason,
    updatedAt,
  });
  if (!w.ok) return w.conflict ? CAS_MISS : "payment write failed";
  const projected = await projectBooking(deps, { ...payment, state, amountCapturedMinor: next.capturedMinor, amountRefundedMinor: next.refundedMinor, updatedAt });
  if (projected === CAS_MISS) return CAS_MISS; // the stale-path re-run re-projects from the newer row; this delivery's money is already booked and idempotent
  if (projected !== null) return projected;
  return "applied";
}

async function applyRefund(deps: PaymentSliceDeps, snap: RefundSnapshot): Promise<WebhookEventOutcome | string> {
  // The MONEY of a refund is booked from the intent's refunded counter (applyIntent); this records the refund's own state.
  const found = await deps.store.findRefundByRef(deps.provider.id, snap.refundRef);
  if (!found.ok) return "store unreadable";
  if (!found.value) return "ignored";
  if (!isNewer(refundBody(found.value.lastSnapshot), { kind: "refund", refund: snap }, bodyTime)) return "stale";
  const w = await deps.store.updateRefund(found.value.id, { state: snap.state, amountMinor: snap.amount.amountMinor, lastSnapshot: snap });
  return w.ok ? "applied" : "refund write failed";
}

async function applyRecipient(deps: PaymentSliceDeps, body: Extract<PaymentWebhookBody, { kind: "recipient" | "recipient_disconnected" }>): Promise<WebhookEventOutcome | string> {
  const ref = body.kind === "recipient" ? body.recipient.recipientRef : body.recipientRef;
  const found = await deps.store.findRecipientByRef(deps.provider.id, ref);
  if (!found.ok) return "store unreadable";
  if (!found.value) return "ignored";
  const held = found.value;
  if (body.kind === "recipient" && body.recipient.livemode) return "ignored";
  const candidate = body.kind === "recipient" ? recipientRecord(held.partyId, deps.provider.id, body.recipient) : disconnectedRecipient(held, body.observedAt);
  if (olderRecipientProof(candidate, held)) return "stale";
  const w = await deps.store.updateExistingRecipient(candidate);
  if (!w.ok) return "recipient write failed";
  if (!w.value) return "ignored";
  return olderRecipientProof(candidate, w.value) ? "stale" : "applied";
}

const PAYOUT_STATE: Record<PayoutSnapshot["state"], MonthlyPayoutState> = {
  pending: "pending", on_hold: "held", in_transit: "in_transit", paid: "paid",
  failed: "failed", returned: "returned", canceled: "canceled", reversed: "canceled",
};

async function applyPayout(deps: PaymentSliceDeps, snap: PayoutSnapshot, event: PaymentWebhookEvent): Promise<WebhookEventOutcome | string> {
  if (snap.reference?.kind !== "rab_monthly_payout" || typeof snap.reference.id !== "string" || snap.reference.id.length === 0) return "ignored";
  if (event.provider !== deps.provider.id || event.endpoint !== "connect" || event.accountRef !== snap.recipientRef ||
    snap.kind !== "payout" || snap.livemode !== event.livemode) return "payout event binding mismatch";
  const occurredAt = event.occurredAt;
  const found = await deps.store.findPayoutByRef(deps.provider.id, snap.payoutRef);
  if (!found.ok) return "store unreadable";
  const referenced = found.value ? found : await deps.store.getPayout(snap.reference.id);
  if (!referenced.ok) return "store unreadable";
  let payout = referenced.value;
  if (!payout) return "ignored";
  if (payout.id !== snap.reference.id || payout.provider !== event.provider || payout.recipientRef !== snap.recipientRef ||
    payout.amountMinor !== snap.amount.amountMinor || payout.currency !== snap.amount.currency ||
    (payout.payoutRef !== null && payout.payoutRef !== snap.payoutRef)) return "payout record binding mismatch";
  if (payout.payoutRef === null) {
    if ((payout.state !== "planned" && payout.state !== "held") || payout.lastSnapshot !== null) return "payout cannot recover an unrecorded reference in this state";
    const bound = await deps.store.transitionPayout(payout.id, [payout.state], {
      state: "requested", payoutRef: snap.payoutRef, updatedAt: deps.now().toISOString(),
    });
    if (!bound.ok) return bound.conflict ? "payout changed concurrently" : "payout reference write failed";
    payout = { ...payout, state: "requested", payoutRef: snap.payoutRef };
  }
  if (!isNewer(payoutBody(payout.lastSnapshot), { kind: "payout", payout: snap }, bodyTime)) return "stale";
  const wasPaid = payout.lastSnapshot?.state === "paid";
  if (snap.state === "paid" && !wasPaid) {
    const f = await postAll(deps, [planPayoutPaidPosting(payout, occurredAt)]);
    if (f) return f;
  }
  if (snap.state === "returned") {
    // A return only reverses money that was booked as paid. Book "paid" first if this is the first we hear of it.
    const f = await postAll(deps, [planPayoutPaidPosting(payout, occurredAt), planPayoutReturnedPosting(payout, occurredAt)]);
    if (f) return f;
  }
  const w = await deps.store.transitionPayout(payout.id, [payout.state], {
    state: PAYOUT_STATE[snap.state],
    failureCode: snap.failureCode,
    lastSnapshot: snap,
    updatedAt: deps.now().toISOString(),
  });
  if (!w.ok) return w.conflict ? "payout changed concurrently" : "payout write failed";
  // A failed or returned payout releases its payments for the next run: nothing was paid out after all.
  if (snap.state === "failed" || snap.state === "returned" || snap.state === "canceled" || snap.state === "reversed") {
    for (const id of payout.bookingPaymentIds) {
      const u = await deps.store.updatePayment(id, { payoutId: null, updatedAt: deps.now().toISOString() });
      if (!u.ok) return "payment release write failed";
    }
  }
  return "applied";
}

async function applyDispute(deps: PaymentSliceDeps, snap: DisputeSnapshot, event: PaymentWebhookEvent): Promise<WebhookEventOutcome | string> {
  const found = await deps.store.findPaymentByIntent(deps.provider.id, snap.intentRef);
  if (!found.ok) return "store unreadable";
  const payment = found.value;
  if (!payment) return "ignored";
  if (event.provider !== payment.provider || event.endpoint !== "connect" || event.accountRef !== payment.recipientRef ||
      snap.recipientRef !== payment.recipientRef || event.livemode || snap.livemode) return "dispute payment binding differs";

  const money = snap.amount;
  const verifiedLossAmount = money && money.currency === payment.amount.currency && Number.isSafeInteger(money.amountMinor)
    && money.amountMinor > 0 && money.amountMinor <= payment.amountCapturedMinor && money.amountMinor <= payment.amount.amountMinor
    ? money.amountMinor : null;
  const unverifiedLoss = snap.state === "lost" && verifiedLossAmount === null;
  const holdReason = "dispute_amount_unverified";
  let state: BookingPaymentRecord["state"] = payment.state === "reversed" ? "reversed" : "disputed";
  let retry: string | null = null;
  if (snap.state === "lost") {
    if (verifiedLossAmount === null) {
      retry = "dispute amount cannot be booked against the captured payment";
    } else {
      const failure = await postAll(deps, [planChargebackPosting(payment, snap.disputeRef, verifiedLossAmount, event.occurredAt)]);
      if (failure) return failure;
      state = "reversed";
    }
  } else if (state !== "reversed" && payment.failureReason !== holdReason) {
    if (snap.state === "won" && payment.amountCapturedMinor <= 0) {
      retry = "dispute payment capture unavailable";
    } else if (snap.state === "won" || payment.state !== "disputed") {
      // A win for one dispute cannot clear a different unresolved dispute. A late
      // opening may preserve an already-payable state only if its own win is confirmed.
      const clearance = await deps.provider.getIntentDisputeClearance({
        intent: { intentRef: snap.intentRef, chargeModel: payment.chargeModel, recipientRef: payment.recipientRef },
        requiredWonDisputeRef: snap.disputeRef,
      }).catch(() => null);
      if (clearance?.status !== "ok") {
        retry = "current dispute history unavailable";
      } else if (clearance.value === "clear") {
        state = snap.state === "won" ? stateFromIntent({
          state: "succeeded", amountCapturedMinor: payment.amountCapturedMinor, amountRefundedMinor: payment.amountRefundedMinor,
        }) : payment.state;
      } else if (snap.state === "won") {
        retry = "current dispute history does not confirm clearance";
      }
    }
  }

  // Save the hold before asking for a retry. Another dispute's win cannot
  // release an unverified loss, including one recorded before the opening.
  const failureReason = unverifiedLoss ? holdReason : payment.failureReason;
  let updatedAt = payment.updatedAt;
  if (state !== payment.state || failureReason !== payment.failureReason) {
    const now = deps.now().getTime();
    updatedAt = new Date(Math.max(now, Date.parse(payment.updatedAt) + 1)).toISOString();
    const saved = await deps.store.updatePaymentIfUnchanged(payment.id, payment, { state, failureReason, updatedAt });
    if (!saved.ok) return saved.conflict ? "dispute payment changed concurrently" : "dispute payment write failed";
  }
  const projection = await projectBooking(deps, { ...payment, state, updatedAt });
  if (projection === CAS_MISS) return "dispute payment changed during booking projection";
  return projection ?? retry ?? "applied";
}

/** Only signature-verified provider events can establish a booked commission.
 * Validate account and payment ownership before recording a provider fact.
 * Synchronous checkout and refund responses can arrive before this delivery. */
type CommissionProof = Parameters<PaymentSliceDeps["store"]["recordCommissionProof"]>[0];

async function prepareVerifiedCommission(deps: PaymentSliceDeps, event: PaymentWebhookEvent): Promise<CommissionProof | string | null> {
  const body = event.body;
  const intent = body.kind === "payment_intent" ? body.intent : null;
  const refund = body.kind === "refund" ? body.refund : null;
  const dispute = body.kind === "dispute" ? body.dispute : null;
  const fact = intent ?? refund ?? dispute;
  if (!fact) return null;
  const found = await deps.store.findPaymentByIntent(event.provider, fact.intentRef);
  if (!found.ok) return "commission payment read failed";
  const payment = found.value;
  if (!payment) return null;
  const held = await deps.store.holdsBookingCommission(payment.bookingId);
  if (!held.ok) return "commission terms unreadable";
  if (!held.value) return null;
  if (event.livemode || fact.livemode || event.endpoint !== "connect" || event.accountRef !== payment.recipientRef
      || fact.recipientRef !== payment.recipientRef || payment.provider !== event.provider || (!dispute && fact.amount?.currency !== payment.amount.currency)) {
    return "commission provider facts differ";
  }
  if (refund) {
    const bound = await deps.store.findRefundByRef(event.provider, refund.refundRef);
    if (!bound.ok) return "refund binding unreadable";
    if (bound.value && (bound.value.bookingPaymentId !== payment.id || bound.value.currency !== refund.amount.currency ||
        (bound.value.amountMinor !== null && bound.value.amountMinor !== refund.amount.amountMinor))) return "refund binding differs";
    if (refund.state !== "succeeded") return null;
  }
  if (intent && (!event.confirmsCapture || intent.state !== "succeeded" || intent.amountCapturedMinor !== payment.amount.amountMinor)) return null;
  return {
    provider: event.provider, event: event.providerEventId, kind: dispute ? "dispute" : intent ? "capture" : "refund",
    payment: payment.id, intent: fact.intentRef, reference: dispute?.disputeRef ?? refund?.refundRef ?? fact.intentRef, recipient: payment.recipientRef,
    currency: payment.amount.currency, amount: intent?.amountCapturedMinor ?? refund?.amount.amountMinor ?? 0, fee: intent?.platformFeeCollectedMinor ?? null,
  };
}

/** Process one delivery end to end. Never throws. */
export async function processPaymentWebhook(deps: PaymentSliceDeps, delivery: WebhookDelivery): Promise<SliceOutcome> {
  try {
    const v = await deps.provider.verifyAndParseWebhook(delivery);
    if (v.status !== "ok") {
      if (v.status === "failed" && (v.reason === "signature_invalid" || v.reason === "webhook_malformed" || v.reason === "invalid_request")) {
        return outcome(400, { error: v.reason });
      }
      if (v.status === "unavailable" && v.reason === "livemode_not_allowed") return outcome(409, { error: "livemode_not_allowed" });
      return RETRY(`${v.status}:${v.reason}`);
    }
    const event = v.value;
    const receipt = await deps.store.recordWebhookEvent(event.provider, event.providerEventId, {
      endpoint: event.endpoint, type: event.providerEventType, occurredAt: event.occurredAt,
    });
    if (!receipt.ok) return RETRY("event record unavailable");

    const commission = await prepareVerifiedCommission(deps, event);
    if (typeof commission === "string") return RETRY(commission);
    // A prior server may have acknowledged a legitimate provider object without
    // the new proof. Only a verified redelivery can complete it.
    // Older workers could acknowledge a capture or cumulative refund during a processor outage.
    // Its verified intent can now pass through the normal idempotent booking and ledger writes.
    const retryIgnoredIntent = receipt.value.previouslyIgnored && event.body.kind === "payment_intent";
    if (receipt.value.alreadyProcessed && !retryIgnoredIntent) {
      if (commission && !(await deps.store.recordCommissionProof(commission)).ok) return RETRY("booking commission proof could not reconcile");
      return outcome(200, { received: true, outcome: "duplicate" });
    }
    // Persist the non-payable condition before any mutable dispute projection.
    if (commission?.kind === "dispute" && !(await deps.store.recordCommissionProof(commission)).ok) return RETRY("booking dispute hold unavailable");
    let result: WebhookEventOutcome | string;
    switch (event.body.kind) {
      case "payment_intent": result = await applyIntent(deps, event.body.intent, event.occurredAt, event.providerEventId); break;
      case "refund": result = await applyRefund(deps, event.body.refund); break;
      case "recipient":
      case "recipient_disconnected": result = await applyRecipient(deps, event.body); break;
      case "payout": result = await applyPayout(deps, event.body.payout, event); break;
      case "dispute": result = await applyDispute(deps, event.body.dispute, event); break;
      default: result = "ignored";
    }
    if (result !== "applied" && result !== "stale" && result !== "ignored" && result !== "duplicate") return RETRY(result);
    if (commission && commission.kind !== "dispute" && !(await deps.store.recordCommissionProof(commission)).ok) return RETRY("booking commission proof could not reconcile");
    if (retryIgnoredIntent && result === "ignored") return outcome(200, { received: true, outcome: "duplicate" });
    const done = await deps.store.markWebhookEventProcessed(event.provider, event.providerEventId, result);
    if (!done.ok) return RETRY("event mark failed");
    return outcome(200, { received: true, outcome: result });
  } catch {
    return RETRY("unexpected error");
  }
}

/** Two timestamps name the same instant, whatever their text form (PostgREST "…+00:00" vs JS "….000Z"). An unparsable one never matches. */
export function sameInstant(a: string, b: string): boolean {
  const x = Date.parse(a), y = Date.parse(b);
  return Number.isFinite(x) && Number.isFinite(y) && x === y;
}

import { disconnectedRecipient, olderRecipientProof, recipientRecord } from "./recipientProof.js";
