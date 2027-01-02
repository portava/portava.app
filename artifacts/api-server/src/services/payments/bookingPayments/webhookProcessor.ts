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
 *   4. write the new snapshot, state and disputes together with the postings
 *      they owe, in ONE transaction (4393, paymentWrite.ts); then the booking's
 *      payment_status
 *   5. return the fee Portava owes on a lost dispute (lossShare.ts)
 *   6. mark the event processed — LAST
 * A failure at 2–6 answers 503 and marks nothing, so the provider re-delivers
 * and every step re-runs; step 4 happens once and step 5 asks for a total, so a
 * re-run converges. A booking never reads as paid on money the books do not
 * hold (`09` §2: the ledger is the source of truth). Payouts are recorded
 * first, because the books may have to refuse them, and the posting one owes is
 * asserted again on every later delivery until they take it.
 *
 * ── WHAT EACH ANSWER MEANS TO THE PROVIDER ──────────────────────────────────
 *   200  processed (applied / duplicate / stale / ignored) — do not retry
 *   400  signature invalid or body unreadable — retrying the same bytes is futile
 *   409  a verified LIVE-mode event while live is not allowed — a configuration
 *        fault this deployment refuses; not booked
 *   503  could not be processed now (store or ledger unavailable) — retry
 */
import {
  intentHandle,
  type DisputeSnapshot,
  type UnreadableDispute,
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
import { decideDispute, heldDispute, holdUnreadable, stateWithDisputes } from "./disputeEvidence.js";
import { planChargebackPosting } from "./ledgerPostings.js";
import { agreedFee, lostMinor, refundFeeInAllMinor } from "./lossShare.js";
import type { BookingPaymentRecord, BookingPaymentState, MonthlyPayoutState, RefundRecord, WebhookEventOutcome } from "./model.js";
import { feeReturnKey, lossShareOf, planChange, writeChange } from "./paymentWrite.js";
import { payoutEnded, settlePayout } from "./payoutSettlement.js";
import { attemptOf, ended } from "./refundAttempts.js";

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
    case "dispute": case "dispute_unreadable": return b.dispute.updatedAt;
    default: return "";
  }
};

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

/**
 * Book what the provider says about one charge, once. Also used by refundReconciliation.ts, so both book the same.
 * `readFrom`: the payment as it was before the provider was read for this. See applyIntentOnce.
 */
export async function applyIntent(deps: PaymentSliceDeps, snap: PaymentIntentSnapshot, occurredAt: string, readFrom?: BookingPaymentRecord): Promise<WebhookEventOutcome | string> {
  const r = await bookIntent(deps, snap, occurredAt, readFrom);
  return done(r) ? (await returnFees(deps, snap.intentRef)) ?? r : r;
}

const done = (r: string): boolean => r === "applied" || r === "stale";
/** The journal refused the counters because the Buddy's account cannot take them: more than this charge ever gave it. */
export const balanceTooLow = (r: string): boolean => r.startsWith("payment not written: insufficient_balance");

/** Book the counters and nothing else: no fee is returned. disputeReconciliation.ts does this before it decides. */
export async function bookIntent(deps: PaymentSliceDeps, snap: PaymentIntentSnapshot, occurredAt: string, readFrom?: BookingPaymentRecord): Promise<WebhookEventOutcome | string> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const r = await applyIntentOnce(deps, snap, occurredAt, readFrom);
    if (r !== CAS_MISS) return r;
  }
  return "payment changed concurrently on every attempt";
}

/**
 * Portava bears its share of a lost dispute by giving its fee back to the Buddy at the provider, up to the total the
 * rule names (lossShare.ts). The books hold that share as an adjustment until the provider confirms the fee; the Buddy is
 * owed the same either way. Asked by every event of the charge and before the Buddy's next payout, always as a total
 * under one key per charge, so a fee is never returned twice. Null when there is nothing to do, it is done, or the
 * provider refused for good: rab_loss_findings() lists what is left for Finance. A text says why to try again later.
 *
 * A loss that another report contradicts is not counted: a fee that went back for a dispute that was won cannot be fetched
 * back. Finance settles the contradiction first.
 */
export async function returnLossFee(deps: PaymentSliceDeps, intentRef: string): Promise<string | null> {
  const found = await deps.store.findPaymentByIntent(deps.provider.id, intentRef);
  if (!found.ok) return "store unreadable";
  const p = found.value;
  if (!p || p.state !== "reversed" || !p.lossAdjustmentMinor || p.platformFeeRefundedMinor >= p.platformFeeCollectedMinor) return null;
  const evidence = await deps.store.readDisputeEvidence(p.id);
  if (!evidence.ok) return "dispute evidence unreadable";
  const certain = Object.fromEntries(Object.entries(evidence.value).filter(([, d]) => d.reconcile === null));
  if (lostMinor(certain) === 0) return null; // what a refund by hand kept of the fee is not sent for a loss nobody is sure of
  const total = lossShareOf(p, p, certain).feeTargetMinor;
  return total > p.platformFeeRefundedMinor ? feeProblem(await bringFeeTo(deps, p, intentRef, total)) : null;
}

/**
 * Portava's part of the fee for what was refunded by hand after the Buddy was paid for the charge (owner, 2026-12-18): that
 * comes off the Buddy's next payouts like a lost dispute, so Portava bears its part of it as well. rab_refund_fees_owed
 * (4394) says which charges and how much. Every event of the charge asks, so does the payout once it is known to have
 * arrived, and so does the Buddy's next payout. Null as for a loss.
 */
export async function returnRefundFeesOwed(deps: PaymentSliceDeps, party: string, currency: string, only?: string): Promise<string | null> {
  const owed = await deps.store.listRefundFeesOwed(party, currency);
  if (!owed.ok) return "store unreadable";
  let left: string | null = null;
  for (const { paymentId, intentRef, totalMinor } of owed.value) {
    if (only !== undefined && paymentId !== only) continue;
    const p = await deps.store.findPaymentByIntent(deps.provider.id, intentRef);
    const problem = !p.ok ? "store unreadable" : p.value ? feeProblem(await bringFeeTo(deps, p.value, intentRef, totalMinor)) : null;
    left ??= problem;
  }
  return left;
}

/** What Portava owes at the provider on this charge now: its share of a loss, or of a refund made after the Buddy was paid. */
async function returnFees(deps: PaymentSliceDeps, intentRef: string): Promise<string | null> {
  const found = await deps.store.findPaymentByIntent(deps.provider.id, intentRef);
  if (!found.ok) return "store unreadable";
  const p = found.value;
  return p?.payoutId && (p.state === "partially_refunded" || p.state === "refunded") ? returnRefundFeesOwed(deps, p.recipientPartyId, p.amount.currency, p.id) : returnLossFee(deps, intentRef);
}

/** `unbooked`: the provider has returned it, and why the books do not say so yet. `again`: asking once more may change it. */
export type FeeReturn =
  | { readonly state: "returned"; readonly returnedMinor: number; readonly unbooked: string | null }
  | { readonly state: "pending"; readonly returnedMinor: null; readonly why: string; readonly again: boolean };
/** Why to come back for a fee, or null: it is back, or the provider refused for good. */
export const feeProblem = (f: FeeReturn | null): string | null => f === null ? null : f.state === "returned" ? f.unbooked : f.again ? `fee not returned yet: ${f.why}` : null;
const feePending = (why: string, again: boolean): FeeReturn => ({ state: "pending", returnedMinor: null, why, again });

/**
 * Portava's part of the fee for OUR refunds of this charge. The provider takes its proportion along with a refund by itself.
 * Where it was told to keep it, what is due follows here as one total, once the refund is made: one that failed may have
 * taken its part already, and a review approves another amount than the proportion. The same for a refund that somebody made
 * by hand in place of ours, once Finance has named it (`byHand`). Every way in which such a refund is found made asks: the
 * answer to it, its event, Finance, and the same request again. So one that was not answered is asked for again, and the
 * report lists it until then (rab_loss_findings, `refund_fee_not_returned`).
 *
 * Never more than our own refunds are due: nobody decided to give Portava's part of any other refund by hand back, unless the
 * Buddy had been paid by then (returnRefundFeesOwed), and the report lists that as well. Nothing is sent while the charge is disputed or lost: what a loss owes includes it (lossShare.ts).
 * Whoever asked for the refund leaves the booking to its event (`book`), like that of the refund itself. Null when nothing is missing.
 */
export async function returnRefundFee(deps: PaymentSliceDeps, intentRef: string, { byHand = false, book = true } = {}): Promise<FeeReturn | null> {
  const found = await deps.store.findPaymentByIntent(deps.provider.id, intentRef);
  if (!found.ok) return feePending("store unreadable", true);
  const p = found.value;
  if (!p) return null;
  const rows = await deps.store.listRefundsForPayment(p.id);
  if (!rows.ok) return feePending("store unreadable", true);
  const made = rows.value.filter((r) => r.state === "succeeded"), reviewed = made.some((r) => carriesReview(p, r.idempotencyKey)) ? p.refundAllocation : undefined;
  if (!reviewed && !byHand && made.every((r) => r.refundPlatformFee)) return null;
  const refundedMinor = Math.min(p.amountCapturedMinor, made.reduce((sum, r) => sum + (r.amountMinor ?? p.amountCapturedMinor), 0));
  const total = refundFeeInAllMinor({ capturedMinor: p.amountCapturedMinor, refundedMinor, feeCollectedMinor: p.platformFeeCollectedMinor, ...agreedFee(reviewed, refundedMinor) });
  // The provider rounds each refund's part down, and the total is rounded once: rab_loss_findings allows the same.
  const rounding = reviewed || refundedMinor >= p.amountCapturedMinor ? 0 : made.filter((r) => r.refundPlatformFee).length;
  if (total - p.platformFeeRefundedMinor <= rounding) return null;
  return p.state === "succeeded" || p.state === "partially_refunded" || p.state === "refunded" ? bringFeeTo(deps, p, intentRef, total, book, refundedMinor) : feePending("the charge is disputed", false);
}

/** Does this refund carry out what was decided about the fee: the booking's review, or an agreed price change? An older server's request for everything names no review, so each counts as one (4393, rab_close_failed_refund). */
function carriesReview(p: BookingPaymentRecord, key: string): boolean {
  const { request } = attemptOf(key);
  if (p.refundAllocation?.parts) return p.refundAllocation.parts.some((x) => x.request === request);
  return !!p.refundAllocation && [`req:segment/${p.bookingId}`, "full"].some((seq) => request.endsWith(`:support_decision:${seq}`));
}

/** Ask the provider to bring the fee it returned on this charge up to this total, and book what the charge says then. */
async function bringFeeTo(deps: PaymentSliceDeps, p: BookingPaymentRecord, intentRef: string, totalMinor: number, book = true, ownMinor = 0): Promise<FeeReturn> {
  if (!deps.provider.capabilities().exactPlatformFeeReturn) return feePending("capability_not_supported", false);
  const r = await deps.provider.returnPlatformFee({ idempotencyKey: feeReturnKey(p.id), intent: intentHandle({ ...p, intentRef }), totalReturnedMinor: totalMinor, ...(p.state === "reversed" ? { lostDispute: true as const } : { refundedAtLeastMinor: Math.max(p.amountRefundedMinor, ownMinor) }) });
  // Another total was asked for under this key a moment ago: the next reading sees what came of it.
  if (r.status !== "ok") return feePending(r.reason, (r.status === "failed" || r.status === "unavailable") && (r.retriable || r.reason === "idempotency_conflict"));
  if (r.value.platformFeeRefundedMinor < totalMinor) return feePending("less came back than was asked for", true);
  const booked = book ? await bookIntent(deps, asOfSecond(r.value), r.value.updatedAt) : "applied";
  return { state: "returned", returnedMinor: r.value.platformFeeRefundedMinor, unbooked: done(booked) ? null : booked };
}

/** As of the whole second it was read in, like the provider's own events: none made after it then looks older. */
const asOfSecond = (s: PaymentIntentSnapshot): PaymentIntentSnapshot => ({ ...s, updatedAt: new Date(Math.floor(Date.parse(s.updatedAt) / 1000) * 1000).toISOString() });

/**
 * The booking's payment_status from the payment row as it stands; CAS_MISS when the row moved underneath. A booking can
 * have several attempts, and the one that took money decides: the end of another one says nothing about it, and a booking
 * is not refunded while an attempt still holds its money, nor failed while another one is open. A dispute writes no status
 * of its own (the payment row carries it), but one that was heard before the capture leaves the booking to say it was paid,
 * also where an earlier try of the same payment had failed.
 */
async function projectBooking(deps: PaymentSliceDeps, payment: BookingPaymentRecord): Promise<string | null | typeof CAS_MISS> {
  let bs = bookingStatusFor(payment.state);
  if (!bs) {
    if (payment.amountCapturedMinor === 0) return null;
    for (const unpaid of ["pending", "failed"]) {
      const paid = await deps.store.setBookingPaymentStatus(payment.bookingId, "captured", unpaid);
      if (!paid.ok && !paid.conflict) return "booking payment_status write failed";
    }
    return null;
  }
  const all = await deps.store.listPaymentsForBooking(payment.bookingId);
  if (!all.ok) return "store unreadable";
  const others = all.value.filter((p) => p.id !== payment.id);
  if (payment.amountCapturedMinor === 0 && others.some((p) => p.amountCapturedMinor > 0 || (bs === "failed" && STILL_OPEN.includes(p.state)))) return null;
  if (bs === "refunded" && others.some((p) => p.state !== "reversed" && p.amountCapturedMinor > p.amountRefundedMinor)) bs = "partial";
  // An additional payment does not undo that part of an earlier one went back.
  if (bs === "captured" && others.some((p) => p.amountRefundedMinor > 0 && p.amountCapturedMinor > p.amountRefundedMinor)) bs = "partial";
  const b = await deps.store.setBookingPaymentStatus(payment.bookingId, bs);
  if (!b.ok) return "booking payment_status write failed";
  const again = await deps.store.listPaymentsForBooking(payment.bookingId);
  if (!again.ok) return "store unreadable";
  // Another delivery wrote one of them after it was read (compared as INSTANTS: PostgREST answers "+00:00", JS writes "Z" — verifier NEW-1).
  const read = new Map([...others, payment].map((p) => [p.id, p.updatedAt]));
  return again.value.every((p) => { const was = read.get(p.id); return was !== undefined && sameInstant(p.updatedAt, was); }) ? null : CAS_MISS;
}
/** An attempt that the payer can still complete. */
const STILL_OPEN: readonly BookingPaymentState[] = ["creating", "awaiting_payment", "processing"];

/**
 * A refund that fails lowers the charge's total, and between two reports of one second the higher total counts
 * (paymentEventFold.ts). A charge that was read again because a refund failed is newer than everything recorded before
 * that reading, so it counts then, as long as nothing was recorded since `readFrom`.
 */
async function applyIntentOnce(deps: PaymentSliceDeps, snap: PaymentIntentSnapshot, occurredAt: string, readFrom: BookingPaymentRecord | undefined): Promise<WebhookEventOutcome | string | typeof CAS_MISS> {
  const found = await deps.store.findPaymentByIntent(deps.provider.id, snap.intentRef);
  if (!found.ok) return "store unreadable";
  const payment = found.value;
  if (!payment) return "ignored"; // an intent this platform did not create through this slice
  if (snap.amount.amountMinor !== payment.amount.amountMinor || snap.amount.currency !== payment.amount.currency) {
    return "provider reported a different original amount for this intent; refusing to book it";
  }
  const last = payment.lastSnapshot;
  const fell = readFrom !== undefined && last !== null && sameInstant(last.updatedAt, snap.updatedAt) && snap.amountRefundedMinor < last.amountRefundedMinor;
  if (fell && !sameInstant(payment.updatedAt, readFrom.updatedAt)) return "the charge changed while it was read";
  if (!fell && !isNewer(intentBody(last), { kind: "payment_intent", intent: snap }, bodyTime)) {
    // Stale or a re-delivery of what is already applied. Re-assert the booking's
    // projection from the CURRENT payment state: if an earlier delivery wrote the
    // payment and then failed on the booking, this is what completes it.
    const projected = await projectBooking(deps, payment);
    if (projected !== null) return projected;
    return "stale";
  }

  // Only a lost dispute changes what the counters owe the journal.
  const evidence = payment.state === "reversed" ? await deps.store.readDisputeEvidence(payment.id) : { ok: true as const, value: {} };
  if (!evidence.ok) return "dispute evidence unreadable";
  const next = {
    amountCapturedMinor: snap.amountCapturedMinor,
    amountRefundedMinor: snap.amountRefundedMinor,
    platformFeeCollectedMinor: snap.platformFeeCollectedMinor,
    platformFeeRefundedMinor: snap.platformFeeRefundedMinor,
    settlement: snap.settlement ?? payment.settlement,
  };
  const change = planChange(payment, evidence.value, evidence.value, next, occurredAt, snap.capturedAt);

  // The provider said already that the payer's part is done (checkout.ts reads it when they press again). There is no way back
  // from that to waiting for them: this event was sent before, and the one that books the money follows.
  const behind = payment.state === "processing" && (payment.intentState === "succeeded" || payment.intentState === "requires_capture")
    && snap.amountCapturedMinor === 0 && (snap.state === "requires_payment_method" || snap.state === "requires_confirmation" || snap.state === "requires_action");
  let state = stateFromIntent(snap);
  if (behind) state = payment.state;
  else if (payment.state === "disputed" || payment.state === "reversed") state = payment.state; // a dispute outranks the money status
  else if ((payment.state === "failed" || payment.state === "canceled") && snap.amountCapturedMinor === 0) state = payment.state; // an ended attempt is not reopened by a late event; only captured money would
  // A payment method that was SUBMITTED (confirmed, or sent to authenticate) and
  // is now wanted again failed: that attempt is `failed`, explicitly. An intent
  // that was never submitted shows the same provider state, so the record's own
  // history decides, not the snapshot alone.
  else if (snap.state === "requires_payment_method" && (payment.state === "processing" || payment.intentState === "requires_action")) state = "failed";
  // A `requires_confirmation` snapshot predates any confirmation: it never moves a submitted payment backwards.
  else if (snap.state === "requires_confirmation" && payment.state === "processing") state = "processing";
  const w = await writeChange(deps, payment, {
    ...next,
    intentState: behind ? payment.intentState : snap.state,
    state,
    // A failed attempt's intent stays open, and the payer's card form can still complete it: ending it is owed (checkout.ts).
    ...(snap.state === "canceled" || next.amountCapturedMinor > 0 ? { providerCancelOwed: false } : state === "failed" ? { providerCancelOwed: true } : {}),
    lossAdjustmentMinor: change.lossAdjustmentMinor,
    lastSnapshot: snap,
    failureReason: state === "failed" ? "payment_failed_after_confirmation" : payment.failureReason,
  }, change.postings);
  if (!w.ok) return w.conflict ? CAS_MISS : `payment not written: ${w.detail}`;
  const projected = await projectBooking(deps, { ...payment, ...next, state, updatedAt: w.updatedAt });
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
  if (ended(asked) && ended(snap)) return "stale"; // as in recordRefundReport
  const w = await recordRefund(deps, asked, { refundRef: snap.refundRef, state: snap.state, amountMinor: snap.amount.amountMinor, lastSnapshot: snap });
  return w.ok ? "applied" : w.conflict ? "refund changed concurrently" : "refund write failed";
}

/**
 * Write what the provider reported on the refund exactly as it was read. A worker, another delivery or Finance
 * (refundReconciliation.ts) may have written it since: then nothing is written, and the provider delivers it again.
 */
const recordRefund = (deps: PaymentSliceDeps, read: RefundRecord, patch: Partial<RefundRecord>) =>
  deps.store.updateRefund(read.id, { ...patch, updatedAt: stampAfter(read.updatedAt, deps.now()) }, { states: [read.state], updatedAt: read.updatedAt });

/**
 * What the provider said about the whole charge beside this refund stays with it: an event of the refund does not repeat it,
 * and payouts wait on it (payouts.ts, refundHold). Once the refund fails the charge is read again, and that counts.
 */
export const withChargeReading = (snap: RefundSnapshot, held: RefundSnapshot | null): RefundSnapshot =>
  ended(snap) || snap.chargeRefundedMinor !== undefined || held?.chargeRefundedMinor === undefined ? snap
    : { ...snap, chargeRefundedMinor: held.chargeRefundedMinor, chargeReadAt: held.chargeReadAt ?? held.updatedAt };

/**
 * A refund of ours that was made may still be owed Portava's part of the fee, on every delivery of its event.
 *
 * A refund that failed or was canceled puts its money back on the charge, and no event is promised to say so. The charge is
 * read again, on every delivery of this one, so that the books and the hold on that money follow (4393). That holds for a
 * refund somebody made by hand as well: it is not on record here, and its money is in the charge's total.
 */
async function applyRefund(deps: PaymentSliceDeps, snap: RefundSnapshot, eventId: string): Promise<WebhookEventOutcome | string> {
  const r = await recordRefundReport(deps, snap, eventId);
  if (done(r) && snap.state === "succeeded") return feeProblem(await returnRefundFee(deps, snap.intentRef)) ?? r;
  if ((!done(r) && r !== "ignored") || !ended(snap)) return r;
  const charge = await deps.store.findPaymentByIntent(deps.provider.id, snap.intentRef);
  if (!charge.ok) return "store unreadable";
  if (!charge.value?.intentRef) return r;
  const now = await deps.provider.getPaymentIntent(intentHandle({ ...charge.value, intentRef: charge.value.intentRef }));
  if (now.status !== "ok") return "the charge of a refund that ended could not be read again";
  const booked = await applyIntent(deps, asOfSecond(now.value), now.value.updatedAt, charge.value);
  return done(booked) && r !== "ignored" ? r : booked;
}

async function recordRefundReport(deps: PaymentSliceDeps, snap: RefundSnapshot, eventId: string): Promise<WebhookEventOutcome | string> {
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
  // The row keeps the time it failed: what was asked for since may have been made in its place (refundAttempts.ts). The
  // provider reports the same failure again for less, such as a note that somebody adds to it.
  if (ended(found.value) && ended(snap)) return "stale";
  const w = await recordRefund(deps, found.value, { state: snap.state, amountMinor: snap.amount.amountMinor, lastSnapshot: withChargeReading(snap, found.value.lastSnapshot) });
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
  // It was closed here, and its charges may be in another payout by now. Nothing more is sent to this Buddy until somebody
  // has read the provider (4394). The event stays unprocessed either way.
  const closedId = snap.reference.id;
  const leftAfterAll = async (why: string): Promise<string> =>
    payoutEnded(PAYOUT_STATE[snap.state]) || (await deps.store.payoutReported(closedId)).ok ? why : `${why}, and it could not be marked`;
  if (payout.id !== closedId || payout.provider !== event.provider || payout.recipientRef !== snap.recipientRef ||
    payout.amountMinor !== snap.amount.amountMinor || payout.currency !== snap.amount.currency ||
    (payout.payoutRef !== null && payout.payoutRef !== snap.payoutRef)) {
    const why = "payout record binding mismatch";
    // Another amount or reference than is recorded does not say that nothing left. The record is the one that the event names,
    // also when its reference was typed on another one. An event of another account or provider says nothing about it.
    const named = payout.id === closedId ? referenced : await deps.store.getPayout(closedId);
    if (!named.ok) return "store unreadable";
    return named.value?.provider === event.provider && named.value.recipientRef === snap.recipientRef ? leftAfterAll(why) : why;
  }
  if (payout.payoutRef === null) {
    if ((payout.state !== "planned" && payout.state !== "held") || payout.lastSnapshot !== null) return leftAfterAll("payout cannot recover an unrecorded reference in this state");
    const bound = await deps.store.transitionPayout(payout.id, [payout.state], {
      state: "requested", payoutRef: snap.payoutRef, failureCode: null, updatedAt: deps.now().toISOString(),
    });
    if (!bound.ok) return bound.conflict ? "payout changed concurrently" : "payout reference write failed";
    payout = { ...payout, state: "requested", payoutRef: snap.payoutRef };
  }
  const newer = isNewer(payoutBody(payout.lastSnapshot), { kind: "payout", payout: snap }, bodyTime);
  if (newer) {
    const state = PAYOUT_STATE[snap.state];
    // One that an administrator stated, before it had to be read from the provider (4394). One that was read holds the
    // provider's own report, and a newer report follows it like any other.
    const stated = payout.resolution && !payout.resolution.reconciliation;
    if (stated && (state === "pending" || state === "in_transit" || state === payout.state))
      return (await settlePayout(deps, payout.id))?.detail ?? "stale";
    if (stated && state !== payout.state && !(payout.state === "paid" && state === "returned"))
      return "provider report conflicts with manual payout resolution";
    // Its charges were let go and may be in another payout by now: money reported to have left after all is for Finance
    // to reconcile, not for this row to take back. The unprocessed event keeps the provider's word.
    if (payoutEnded(payout.state) && !payoutEnded(state)) return leftAfterAll(`payout reported ${snap.state} after it was recorded ${payout.state}`);
    const w = await deps.store.transitionPayout(payout.id, [payout.state], {
      state,
      failureCode: snap.failureCode,
      lastSnapshot: snap,
      updatedAt: deps.now().toISOString(),
    });
    if (!w.ok) return w.conflict ? "payout changed concurrently" : "payout write failed";
  }
  const unsettled = await settlePayout(deps, payout.id);
  if (unsettled) return unsettled.detail;
  // Until now nobody knew whether it would arrive, so a refund by hand made meanwhile waits for this.
  return (snap.state === "paid" ? await returnRefundFeesOwed(deps, payout.recipientPartyId, payout.currency) : null) ?? (newer ? "applied" : "stale");
}

/**
 * A dispute event, in any order (4344). Each dispute's accepted facts are held
 * on the payment row and ordered on their own (disputeEvidence.ts), so an older
 * opening, even under a new event id, can no longer overwrite a closed dispute.
 * The evidence, its state, the chargeback and what Portava bears of it are one
 * write. A loss recorded before 4393 may lack its chargeback or its share; the
 * next delivery of that dispute books what is missing. disputeReconciliation.ts
 * also comes through here, with what it read from the provider itself.
 */
export async function applyDispute(deps: PaymentSliceDeps, snap: DisputeSnapshot | UnreadableDispute, event?: PaymentWebhookEvent): Promise<WebhookEventOutcome | string> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const r = await applyDisputeOnce(deps, snap, event);
    if (r !== CAS_MISS) return done(r) ? (await returnFees(deps, snap.intentRef)) ?? r : r;
  }
  return "payment changed concurrently on every attempt";
}

async function applyDisputeOnce(deps: PaymentSliceDeps, snap: DisputeSnapshot | UnreadableDispute, event?: PaymentWebhookEvent): Promise<WebhookEventOutcome | string | typeof CAS_MISS> {
  const found = await deps.store.findPaymentByIntent(deps.provider.id, snap.intentRef);
  if (!found.ok) return "store unreadable";
  const payment: BookingPaymentRecord | null = found.value;
  if (!payment) {
    // Not a Buddy payment: a trail fare charge records its own disputes and,
    // once one is lost, posts its chargeback. Its records have no form for one
    // that could not be read, so that event stays open and the report names it.
    if ("unreadable" in snap) return "a dispute that could not be read, on a charge that is not a Buddy's";
    const { recordFareDispute } = await import("../trailFareAuthority.js");
    const fare = await recordFareDispute(deps.provider, snap, deps.ledger);
    // A held loss is stored and withholds the fare's credit; a retry would not settle it, so it is acknowledged.
    return fare === "recorded" || fare === "held" ? "applied" : fare === "unknown" ? "ignored" : `fare dispute ${fare}`;
  }
  // Buddy checkout only creates direct charges. A Finance read has no webhook
  // envelope, but its snapshot still has to name this payment's account.
  if (payment.provider !== deps.provider.id || payment.intentRef !== snap.intentRef ||
      payment.chargeModel !== "direct" || !payment.recipientRef || snap.recipientRef !== payment.recipientRef ||
      (event && (event.provider !== payment.provider || event.endpoint !== "connect" ||
        event.accountRef !== payment.recipientRef || event.livemode !== snap.livemode))) {
    return "dispute payment binding differs";
  }
  const held = await deps.store.readDisputeEvidence(payment.id);
  if (!held.ok) return "dispute evidence unreadable";
  let decision = "unreadable" in snap ? holdUnreadable(held.value, snap) : decideDispute(held.value, snap, payment);
  if (decision.kind === "reconcile") {
    // Finance settled this dispute from what the provider said later than this report: an event from before it, delivered
    // late, contradicts nothing.
    const settled = await deps.store.disputeSettledAt(payment.id, snap.disputeRef);
    if (!settled.ok) return "finance decisions unreadable";
    // In whole seconds, like the provider's events: one from the same second may be the later of the two.
    if (settled.value !== null && Math.floor(Date.parse(settled.value) / 1000) > Math.floor(Date.parse(snap.updatedAt) / 1000)) decision = { kind: "stale" };
  }
  const evidence = decision.kind === "stale" ? held.value : decision.evidence;
  if (lostMinor(evidence) > 0 && payment.amountCapturedMinor === 0) {
    // The loss came before the capture it takes back. Who bears it depends on that capture, so it is booked first.
    const live = await deps.provider.getPaymentIntent(intentHandle({ ...payment, intentRef: snap.intentRef }));
    if (live.status !== "ok" || live.value.amountCapturedMinor === 0) return "a lost dispute on a charge with no capture yet";
    const booked = await bookIntent(deps, asOfSecond(live.value), live.value.updatedAt);
    return done(booked) ? CAS_MISS : booked;
  }
  const change = planChange(payment, held.value, evidence, payment, snap.updatedAt);
  if (decision.kind === "stale") {
    const accepted = heldDispute(evidence, snap.disputeRef)?.accepted;
    const booked = accepted?.state === "lost" && accepted.amountMinor > 0 ? await deps.store.lossBooked(payment.id, snap.disputeRef) : null;
    if (booked && !booked.ok) return "journal unreadable";
    if (accepted && booked?.ok && !booked.value) {
      const posted = await deps.ledger.post(planChargebackPosting(payment, snap.disputeRef, accepted.amountMinor, accepted.updatedAt));
      if (!posted.ok) return `${posted.reason}: ${posted.detail}`;
    }
    if (change.lossAdjustmentMinor === (payment.lossAdjustmentMinor ?? 0)) return "stale";
  }
  const w = await writeChange(deps, payment, { state: stateWithDisputes(payment, evidence), disputes: evidence, lossAdjustmentMinor: change.lossAdjustmentMinor }, change.postings);
  if (!w.ok) return w.conflict ? CAS_MISS : `dispute not written: ${w.detail}`;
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
      case "refund": result = await applyRefund(deps, event.body.refund, event.providerEventId); break;
      case "recipient": result = await applyRecipient(deps, event.body.recipient); break;
      case "payout": result = await applyPayout(deps, event.body.payout, event); break;
      case "dispute": case "dispute_unreadable": result = await applyDispute(deps, event.body.dispute, event); break;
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
