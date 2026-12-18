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
 * Disputes (4344) and payouts go the other way round: the provider's fact is
 * recorded first, because the books may have to refuse it, and the posting it
 * owes is asserted again on every later delivery until they take it.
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
  type RecipientSnapshot,
  type RefundSnapshot,
  type WebhookDelivery,
} from "../PaymentProvider.js";
import { applyPaymentEvent, emptyPaymentEventState } from "../paymentEventFold.js";
import { outcome, stampAfter, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import { stateFromIntent } from "./checkout.js";
import { decideDispute, heldDispute, stateWithDisputes } from "./disputeEvidence.js";
import {
  planChargebackPosting,
  planPaymentPostings,
  planProviderFeePosting,
  type LedgerPosting,
} from "./ledgerPostings.js";
import type { BookingPaymentRecord, MonthlyPayoutState, RefundRecord, WebhookEventOutcome } from "./model.js";
import { payoutEnded, settlePayout } from "./payoutSettlement.js";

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

/** Book what the provider says about one charge, once. Also used by refundReconciliation.ts, so both book under the same keys. */
export async function applyIntent(deps: PaymentSliceDeps, snap: PaymentIntentSnapshot, occurredAt: string): Promise<WebhookEventOutcome | string> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const r = await applyIntentOnce(deps, snap, occurredAt);
    if (r !== CAS_MISS) return r;
  }
  return "payment changed concurrently on every attempt";
}

/** The booking's payment_status from the payment row as it stands; CAS_MISS when the row moved underneath. */
async function projectBooking(deps: PaymentSliceDeps, payment: BookingPaymentRecord): Promise<string | null | typeof CAS_MISS> {
  const bs = bookingStatusFor(payment.state);
  if (!bs) return null;
  const b = await deps.store.setBookingPaymentStatus(payment.bookingId, bs);
  if (!b.ok) return "booking payment_status write failed";
  const again = await deps.store.findPaymentByIntent(deps.provider.id, payment.intentRef ?? "");
  if (!again.ok) return "store unreadable";
  if (again.value && !sameInstant(again.value.updatedAt, payment.updatedAt)) return CAS_MISS; // another delivery wrote the row after we read it (compared as INSTANTS: PostgREST answers "+00:00", JS writes "Z" — verifier NEW-1)
  return null;
}

async function applyIntentOnce(deps: PaymentSliceDeps, snap: PaymentIntentSnapshot, occurredAt: string): Promise<WebhookEventOutcome | string | typeof CAS_MISS> {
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
  const failure = await postAll(deps, [...planPaymentPostings(payment, prev, next, occurredAt), ...(providerFee ? [providerFee] : [])]);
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
    ...(snap.state === "canceled" || next.capturedMinor > 0 ? { providerCancelOwed: false } : {}),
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
  const projected = await projectBooking(deps, { ...payment, state, updatedAt });
  if (projected === CAS_MISS) return CAS_MISS; // the stale-path re-run re-projects from the newer row; this delivery's money is already booked and idempotent
  if (projected !== null) return projected;
  return "applied";
}

/**
 * A refund whose reply never reached us is still `requested` here, with no reference. The provider reports the key it
 * was asked under, and that names the request exactly. Null when the refund is not one of ours.
 */
async function bindLostRefund(deps: PaymentSliceDeps, snap: RefundSnapshot): Promise<WebhookEventOutcome | string | null> {
  if (!snap.requestKey) return null;
  const payment = await deps.store.findPaymentByIntent(deps.provider.id, snap.intentRef);
  if (!payment.ok) return "store unreadable";
  if (!payment.value) return null;
  const rows = await deps.store.listRefundsForPayment(payment.value.id);
  if (!rows.ok) return "store unreadable";
  const asked = rows.value.find((r) => r.idempotencyKey === snap.requestKey && r.refundRef === null);
  if (!asked) return null;
  const w = await recordRefund(deps, asked, { refundRef: snap.refundRef, state: snap.state, amountMinor: snap.amount.amountMinor, lastSnapshot: snap });
  return w.ok ? "applied" : w.conflict ? "refund changed concurrently" : "refund write failed";
}

/**
 * Write what the provider reported on the refund exactly as it was read. A worker, another delivery or Finance
 * (refundReconciliation.ts) may have written it since: then nothing is written, and the provider delivers it again.
 */
const recordRefund = (deps: PaymentSliceDeps, read: RefundRecord, patch: Partial<RefundRecord>) =>
  deps.store.updateRefund(read.id, { ...patch, updatedAt: stampAfter(read.updatedAt, deps.now()) }, { states: [read.state], updatedAt: read.updatedAt });

async function applyRefund(deps: PaymentSliceDeps, snap: RefundSnapshot, eventId:string): Promise<WebhookEventOutcome | string> {
  // The MONEY of a refund is booked from the intent's refunded counter (applyIntent); this records the refund's own state.
  const found = await deps.store.findRefundByRef(deps.provider.id, snap.refundRef);
  if (!found.ok) return "store unreadable";
  if (!found.value) {
    const bound = await bindLostRefund(deps, snap);
    if (bound !== null) return bound;
    const parent = await deps.provider.readRefundParent?.(snap);
    if (parent?.reference.kind !== "trail_fare") return "ignored";
    const { recoverTrailFareIntent, reconcileFareCredit } = await import("../trailFareAuthority.js");
    const result = await recoverTrailFareIntent(deps.provider, parent, deps.ledger);
    if(result==='linked' && !await reconcileFareCredit(deps.provider,parent,snap,eventId)) return 'fare refund identity unresolved';
    return result === "linked" ? "applied" : "fare refund reconciliation pending";
  }
  if (!isNewer(refundBody(found.value.lastSnapshot), { kind: "refund", refund: snap }, bodyTime)) return "stale";
  const w = await recordRefund(deps, found.value, { state: snap.state, amountMinor: snap.amount.amountMinor, lastSnapshot: snap });
  return w.ok ? "applied" : w.conflict ? "refund changed concurrently" : "refund write failed";
}

async function applyRecipient(deps: PaymentSliceDeps, snap: RecipientSnapshot): Promise<WebhookEventOutcome | string> {
  const found = await deps.store.findRecipientByRef(deps.provider.id, snap.recipientRef);
  if (!found.ok) return "store unreadable";
  if (!found.value) return "ignored";
  const held = found.value;
  if (held.providerUpdatedAt && snap.updatedAt < held.providerUpdatedAt) return "stale";
  const w = await deps.store.upsertRecipient({
    ...held,
    country: snap.country,
    settlementCurrency: snap.settlementCurrency,
    onboarding: snap.onboarding,
    chargesEnabled: snap.chargesEnabled,
    payoutsEnabled: snap.payoutsEnabled,
    requirementsDue: [...snap.requirementsDue],
    providerUpdatedAt: snap.updatedAt,
  });
  return w.ok ? "applied" : "recipient write failed";
}

const PAYOUT_STATE: Record<PayoutSnapshot["state"], MonthlyPayoutState> = {
  pending: "pending", on_hold: "held", in_transit: "in_transit", paid: "paid",
  failed: "failed", returned: "returned", canceled: "canceled", reversed: "canceled",
};

/** A payout report, in any order: record it when it is the newest, then settle what the recorded payout owes. */
async function applyPayout(deps: PaymentSliceDeps, snap: PayoutSnapshot, event: PaymentWebhookEvent): Promise<WebhookEventOutcome | string> {
  if (snap.reference?.kind !== "rab_monthly_payout" || typeof snap.reference.id !== "string" || snap.reference.id.length === 0) return "ignored";
  if (event.provider !== deps.provider.id || event.endpoint !== "connect" || event.accountRef !== snap.recipientRef ||
    snap.kind !== "payout" || snap.livemode !== event.livemode) return "payout event binding mismatch";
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
      state: "requested", payoutRef: snap.payoutRef, failureCode: null, updatedAt: deps.now().toISOString(),
    });
    if (!bound.ok) return bound.conflict ? "payout changed concurrently" : "payout reference write failed";
    payout = { ...payout, state: "requested", payoutRef: snap.payoutRef };
  }
  const newer = isNewer(payoutBody(payout.lastSnapshot), { kind: "payout", payout: snap }, bodyTime);
  if (newer) {
    const state = PAYOUT_STATE[snap.state];
    // One that an administrator stated, before Finance had to read it from the provider (4394). One that was read holds the
    // provider's own report, and a newer report follows it like any other.
    const stated = payout.resolution && !payout.resolution.reconciliation;
    if (stated && (state === "pending" || state === "in_transit" || state === payout.state))
      return (await settlePayout(deps, payout.id))?.detail ?? "stale";
    if (stated && state !== payout.state && !(payout.state === "paid" && state === "returned"))
      return "provider report conflicts with manual payout resolution";
    // Its charges were let go and may be in another payout by now: money reported to have left after all is for Finance
    // to reconcile, not for this row to take back. The unprocessed event keeps the provider's word.
    if (payoutEnded(payout.state) && !payoutEnded(state)) return `payout reported ${snap.state} after it was recorded ${payout.state}`;
    const w = await deps.store.transitionPayout(payout.id, [payout.state], {
      state,
      failureCode: snap.failureCode,
      lastSnapshot: snap,
      updatedAt: deps.now().toISOString(),
    });
    if (!w.ok) return w.conflict ? "payout changed concurrently" : "payout write failed";
  }
  return (await settlePayout(deps, payout.id))?.detail ?? (newer ? "applied" : "stale");
}

/**
 * A dispute event, in any order (4344). Each dispute's accepted facts are held
 * on the payment row and ordered on their own (disputeEvidence.ts), so an older
 * opening, even under a new event id, can no longer overwrite a closed dispute.
 * Order: record the evidence and its state (compare-and-set), THEN post what an
 * accepted loss owes, THEN the processor marks the receipt. Every delivery of a
 * dispute re-asserts its loss's chargeback (an idempotent replay), so a posting
 * that failed after the loss was recorded is completed by whichever delivery
 * of that dispute comes next.
 */
async function applyDispute(deps: PaymentSliceDeps, snap: DisputeSnapshot): Promise<WebhookEventOutcome | string> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const r = await applyDisputeOnce(deps, snap);
    if (r !== CAS_MISS) return r;
  }
  return "payment changed concurrently on every attempt";
}

async function applyDisputeOnce(deps: PaymentSliceDeps, snap: DisputeSnapshot): Promise<WebhookEventOutcome | string | typeof CAS_MISS> {
  const found = await deps.store.findPaymentByIntent(deps.provider.id, snap.intentRef);
  if (!found.ok) return "store unreadable";
  const payment: BookingPaymentRecord | null = found.value;
  if (!payment) {
    // Not a Buddy payment: a trail fare charge records its own disputes and,
    // once one is lost, posts its chargeback.
    const { recordFareDispute } = await import("../trailFareAuthority.js");
    const fare = await recordFareDispute(deps.provider, snap, deps.ledger);
    // A held loss is stored and withholds the fare's credit; a retry would not settle it, so it is acknowledged.
    return fare === "recorded" || fare === "held" ? "applied" : fare === "unknown" ? "ignored" : `fare dispute ${fare}`;
  }
  const held = await deps.store.readDisputeEvidence(payment.id);
  if (!held.ok) return "dispute evidence unreadable";
  const decision = decideDispute(held.value, snap, payment);
  const evidence = decision.kind === "stale" ? held.value : decision.evidence;
  if (decision.kind !== "stale") {
    const state = stateWithDisputes(payment, evidence);
    const nowIso = deps.now().toISOString();
    const updatedAt = Date.parse(nowIso) > Date.parse(payment.updatedAt) ? nowIso : new Date(Date.parse(payment.updatedAt) + 1).toISOString();
    const w = await deps.store.recordDisputeEvidence(payment.id, payment, { state, disputes: evidence, updatedAt });
    if (!w.ok) return w.conflict ? CAS_MISS : "dispute evidence write failed";
  }
  const accepted = heldDispute(evidence, snap.disputeRef)?.accepted;
  if (accepted?.state === "lost" && accepted.amountMinor > 0) {
    // Keyed by the dispute and timed by the provider's own report of the loss, so every delivery posts the SAME content.
    const f = await postAll(deps, [planChargebackPosting(payment, snap.disputeRef, accepted.amountMinor, accepted.updatedAt)]);
    if (f) return f;
  }
  return decision.kind === "stale" ? "stale" : "applied";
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
    if (receipt.value.alreadyProcessed) return outcome(200, { received: true, outcome: "duplicate" });

    let result: WebhookEventOutcome | string;
    switch (event.body.kind) {
      case "payment_intent":
        if(event.body.intent.reference.kind==="trail_fare") {
          const { recoverTrailFareIntent } = await import("../trailFareAuthority.js");
          const recovered=await recoverTrailFareIntent(deps.provider,event.body.intent,deps.ledger);
          result = recovered==="linked" ? "applied" : recovered==="posting_pending"
            ? "fare accounting reconciliation pending" : "fare intent reconciliation pending";
        } else result = await applyIntent(deps, event.body.intent, event.occurredAt);
        break;
      case "refund": result = await applyRefund(deps, event.body.refund,event.providerEventId); break;
      case "recipient": result = await applyRecipient(deps, event.body.recipient); break;
      case "payout": result = await applyPayout(deps, event.body.payout, event); break;
      case "dispute": result = await applyDispute(deps, event.body.dispute); break;
      default: result = "ignored";
    }
    if (result !== "applied" && result !== "stale" && result !== "ignored" && result !== "duplicate") return RETRY(result);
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
