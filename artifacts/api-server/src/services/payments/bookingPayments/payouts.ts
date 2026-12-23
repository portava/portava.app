/**
 * payouts — monthly payouts to buddies, after earnings are finalised, the
 * service is completed and verification is complete; small balances carried
 * forward.
 *
 * Owner ruling (2026-10-04, "Payout schedule"): "Pay creators monthly, after
 * earnings are finalized, services are completed, and required verification is
 * complete. Carry small balances forward to a locally appropriate minimum."
 *
 * ── TWO STEPS, SO A PERSON CAN HOLD ONE ─────────────────────────────────────
 *   plan     for a period (YYYY-MM): each buddy's eligible earnings, per
 *            currency, become ONE `planned` payout row, and the payments in it
 *            are marked as included (so no payment is ever planned twice): each
 *            only while it is unpaid and as it was read. When one is not, the
 *            plan is taken back and the others wait for the next plan. A
 *            total under the minimum — or with NO configured minimum — is a
 *            `carried_forward` row instead, and its payments stay unincluded,
 *            so they roll into the next month's plan.
 *   execute  each `planned` row is requested from the provider. An admin may
 *            HOLD a planned row first (and release it); a held row is skipped.
 * The provider's signed payout events move a requested row to in_transit /
 * paid / failed / returned (webhookProcessor.ts), and only `paid` is booked to
 * the ledger. A failed or returned payout releases its payments to the next
 * plan: nothing was paid after all (payoutSettlement.ts).
 *
 * ── ELIGIBILITY OF ONE PAYMENT (every clause is a refusal reason) ───────────
 *   completed       the booking has `completed_at`, before the period's end
 *   finalised       its dispute window has CLOSED (`dispute_window_expires_at`
 *                   in the past). Unknown is not closed.
 *   settled         only the net after lost and open disputes, with no pending refund
 *   paid_once       no other payment of its booking took money, or Finance decided that it
 *                   counts for nothing and all of it is gone (duplicateDecisions.ts)
 *   changes_settled what its booking's agreed changes give back was made (changeRecords.ts)
 *   same_currency   it settled in the currency it was charged in. A converted
 *                   settlement needs reconciliation by a person: no conversion
 *                   rate is invented here.
 * and of the BUDDY: a current REAL identity verification, and the provider
 * says the account can be paid out (`validateRecipient` ok, payouts enabled).
 *
 * ── THE MINIMUM IS NOT DECIDED, SO IT IS CONFIGURATION WITH NO DEFAULT ──────
 * "a locally appropriate minimum" names no number for any market. Each
 * currency's minimum is read from RAB_PAYOUT_MINIMUMS (e.g. "USD:2500") and a
 * currency with no entry pays NOTHING out — its balance is carried forward with
 * reason `payout_minimum_not_configured`. Inventing a default would be choosing
 * the owner's number for them.
 */
import type { UnavailableReason } from "../PaymentProvider.js";
import { bothAgreed } from "./changeAccounting.js";
import { workOutObligation } from "./changeObligation.js";
import { agreedSupplements, changesHold, readChanges } from "./changeRecords.js";
import { confirmedMinor, readRefunds, transfersOf, type ConfirmedTransfers } from "./confirmedTransfers.js";
import { outcome, refusal, stampAfter, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import { duplicateStanding } from "./duplicateDecisions.js";
import type { DisputeEvidence } from "./disputeEvidence.js";
import { heldMinor, lostMinor, providerFeeMinor } from "./lossShare.js";
import { WRITE_REFUSED, type BookingForPayment, type BookingPaymentRecord, type MonthlyPayoutRecord, type MonthlyPayoutState, type RefundRecord, type Write } from "./model.js";
import { settlePayout } from "./payoutSettlement.js";
import { refundHold } from "./refundAttempts.js";
import { returnLossFee, returnRefundFeesOwed } from "./webhookProcessor.js";

export const PAYOUT_MINIMUMS_ENV = "RAB_PAYOUT_MINIMUMS" as const;

export interface PayoutPolicy {
  /** Minimum payout per currency, integer minor units. A currency absent here pays nothing out. */
  readonly minimumByCurrency: Readonly<Record<string, number>>;
}

/** "USD:2500,GBP:2000" → { USD: 2500, GBP: 2000 }. Malformed tokens are ignored (and so pay nothing out). */
export function payoutPolicyFromEnv(env: NodeJS.ProcessEnv = process.env): PayoutPolicy {
  const out: Record<string, number> = {};
  for (const token of (env[PAYOUT_MINIMUMS_ENV] ?? "").split(",")) {
    const m = /^\s*([A-Z]{3})\s*:\s*(\d{1,12})\s*$/.exec(token);
    if (m) out[m[1] as string] = Number(m[2]);
  }
  return { minimumByCurrency: Object.freeze(out) };
}

/** [start, endExclusive) of a YYYY-MM period in UTC, or null when malformed. */
export function periodBounds(period: string): { start: Date; endExclusive: Date } | null {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  return { start: new Date(Date.UTC(y, mo - 1, 1)), endExclusive: new Date(Date.UTC(y, mo, 1)) };
}

export type IneligibleReason =
  | "segment_settlement_review"
  | "not_completed"
  | "completed_after_period"
  | "dispute_window_open"
  | "finalisation_unknown"
  | "not_settled"
  | "refund_pending"
  | "refund_failed"
  | "refund_incomplete"
  | "transfer_not_confirmed"
  | "booking_paid_twice"
  | "change_not_settled"
  | "change_money_kept"
  | "held_by_the_database"
  | "duplicate_capture_reconciliation_required"
  | "settled_in_other_currency"
  | "booking_unreadable";

/**
 * What one payment is worth to the buddy before its lost disputes are taken off: captured − fee − provider fee −
 * (refunded − fee refunded), and what Portava bears of those disputes (lossShare.ts).
 */
export function netForRecipientMinor(p: BookingPaymentRecord): number {
  return p.amountCapturedMinor - p.platformFeeCollectedMinor - providerFeeMinor(p.settlement, p.amount.currency) - (p.amountRefundedMinor - p.platformFeeRefundedMinor) + (p.lossAdjustmentMinor ?? 0);
}

/** What a plan was made on. Only a refund, or another capture, changes it: a loss and the fee that covers it only reprice. */
const plannedGrossMinor = (p: BookingPaymentRecord): number => p.amountCapturedMinor - p.platformFeeCollectedMinor - p.amountRefundedMinor;

/**
 * Written to a payout's `failureCode` before it is sent, and replaced by whatever the provider answers. A row that still
 * says it counts as possibly sent: no refund and no hold may cross it. No worker resends an unanswered request.
 *
 * `updatedAt` beside it says when the provider was first asked. Both are written just before the request, and taken back
 * by the run that wrote them, when it knows that it sent nothing: it stopped before the request, or the request was turned
 * away. A run that died in between leaves them for reconcile-payout: nothing here can tell that from a lost answer.
 */
const NO_ANSWER = "no_answer_recorded";

/**
 * How long after the first asking the same key still asks about the same payout. Stripe removes keys "after they're at
 * least 24 hours old" (docs.stripe.com/api/idempotent_requests); the hour covers the two clocks. Past it the request
 * would be a new one: it could pay again, and its refusal would say nothing about the first.
 */
const KEY_KEPT_MS = 23 * 3_600_000;

/**
 * Why the database did not let this run write its mark (4394). Nothing was marked and nothing is sent: the owner has not
 * enabled payouts, an earlier payout of this Buddy is closed without proof, this server's clock runs behind, the journal
 * owes this Buddy less than the payout, or Finance confirmed a transfer meanwhile, so that less of a payment is theirs.
 */
const NOT_ALLOWED: ReadonlySet<string> = new Set(["payouts_not_enabled", "earlier_payout_not_settled", "server_clock_is_slow", "journal_does_not_cover_payout", "transfer_not_counted"]);
/** The same, for one booking in the payout only: it was paid twice and Finance has not decided about it, it was changed and nobody could work out what that means, or its traveller was paid by a bank transfer that nobody has confirmed. That can last, and the others do not wait for it. */
const OF_ONE_BOOKING: ReadonlySet<string> = new Set(["finance_answer_required", "second_payment_undecided", "duplicate_capture_reconciliation_required", "transfer_not_confirmed"]);

/**
 * The refusals that the provider keeps under the key: it looked at the request and turned it down. rab_payout_api_guard
 * (4394) takes only these for the answer to a marked request, because an older server may have asked a second time and writes
 * every other one too. This worker writes a refusal only for the one request it sent itself, so it writes any other as
 * `payout_rejected:` and the provider's word.
 */
const KEPT_REFUSALS: ReadonlySet<string> = new Set(["insufficient_balance", "recipient_not_eligible", "payout_rejected"]);

/** Answers the payment guard or the provider gives before a request is taken: nothing was sent, so no outcome is open. */
const NEVER_TAKEN: ReadonlySet<string> = new Set<UnavailableReason>(["rate_limited", "market_not_enabled", "unsupported_market", "unsupported_currency", "charge_model_not_supported",
  "capability_not_supported", "payments_disabled", "provider_not_registered", "provider_not_certified", "fake_not_permitted", "key_absent", "unknown_key_prefix", "live_key_not_allowed"]);

/** This payout has left the Buddy's provider balance, is leaving it, or may have. */
export function payoutMayHaveLeft(payout: Pick<MonthlyPayoutRecord, "state" | "payoutRef" | "failureCode">): boolean {
  return ["requested", "pending", "in_transit", "paid"].includes(payout.state) || (payout.payoutRef === null && payout.failureCode === NO_ANSWER);
}

// Only what no dispute has taken or holds can enter a plan. What a dispute takes beyond this charge's own earnings is in
// rab_payout_balance, whose rab_charge_position (4393) is the same rule.
function availableMinor(p: BookingPaymentRecord, evidence: DisputeEvidence): number {
  const net = netForRecipientMinor(p) - lostMinor(evidence);
  return Math.max(0, net) - heldMinor(evidence, p.amount.currency, net);
}

async function beforeTransfers(deps: PaymentSliceDeps, p: BookingPaymentRecord): Promise<number | null> {
  if (p.state === "succeeded" || p.state === "partially_refunded") return netForRecipientMinor(p);
  if (p.state !== "disputed" && p.state !== "reversed") return 0;
  const evidence = await deps.store.readDisputeEvidence(p.id);
  if (!evidence.ok) return null;
  return Object.keys(evidence.value).length ? availableMinor(p, evidence.value) : 0;
}

/**
 * What this payment has for the Buddy now. Where Portava paid the traveller by a confirmed transfer, that part is not theirs,
 * although their balance at the provider still has it. Without the records of such transfers this is the rule of before.
 */
const available = (deps: PaymentSliceDeps, p: BookingPaymentRecord): Promise<number | null> => (deps.transfers ? withoutTransfers(deps.transfers, p.id, beforeTransfers(deps, p)) : beforeTransfers(deps, p));
async function withoutTransfers(transfers: ConfirmedTransfers, paymentId: string, before: Promise<number | null>): Promise<number | null> {
  const amount = await before;
  if (amount === null || amount <= 0) return amount;
  const kept = await transfers.keptMinor(paymentId);
  return kept.ok ? Math.max(0, amount - kept.value) : null;
}

/**
 * A refund of this payment failed at the bank, and somebody entered that the traveller was paid by bank transfer instead. Until
 * Finance has confirmed that, the Buddy is not paid for it (owner, 2026-12-22: "Yes, make it wait"). Finance ends the waiting
 * either way: it confirms the transfer, or opens the refund again (confirmedTransfers.ts). rab_transfer_waits is the same rule.
 */
function transferHold(deps: PaymentSliceDeps, p: BookingPaymentRecord, refunds: readonly RefundRecord[]): Promise<"transfer_not_confirmed" | "unreadable" | null> | null {
  const entered = refunds.filter((r) => (r.state === "failed" || r.state === "canceled") && (r.paidOutsideMinor ?? 0) > 0);
  if (!deps.transfers || entered.length === 0) return null; // without the records nobody could confirm one
  return transfersOf(deps, p.bookingId).then((confirmed) => (!confirmed.ok ? "unreadable" : entered.some((r) => (r.paidOutsideMinor ?? 0) > confirmedMinor(confirmed.value, { refundId: r.id })) ? "transfer_not_confirmed" : null));
}

/**
 * A booking is paid once. When another payment of it took money as well, usually an earlier attempt that went through late,
 * nothing here can tell which of them is one too many. So neither is paid out until Finance decided it, however the money
 * went back: a refund alone does not settle it (duplicateDecisions.ts).
 * A further charge that pays for an increase the traveller agreed to is not one too many: each pays for something else.
 * One that Finance has to decide about again holds all of them (rab_second_payment_waits is the same rule).
 * The database lets no charge of a changed booking leave without Finance's answer about it, as things stand now. So that is
 * worked out here, and a charge for which it cannot be is left out before it is planned.
 * sql/rab-dispute-payout-reconciliation.sql names these bookings (booking_paid_twice, second_payment_unresolved).
 */
async function bookingPaidTwice(deps: PaymentSliceDeps, p: BookingPaymentRecord): Promise<"booking_paid_twice" | NonNullable<ReturnType<typeof changesHold>> | "change_not_worked_out" | "unreadable" | null> {
  const changes = deps.changes ? await readChanges(deps, p.bookingId) : null;
  if (changes === "unreadable") return "unreadable";
  const supplements = agreedSupplements(changes);
  const all = await deps.store.listPaymentsForBooking(p.bookingId);
  if (!all.ok) return "unreadable";
  const taken = all.value.filter((o) => o.amountCapturedMinor > 0), beside = (o: BookingPaymentRecord) => o.id === p.id || bothAgreed(p, o, supplements);
  if (taken.length > 1) {
    const decisions = deps.duplicates ? await deps.duplicates.forBooking(p.bookingId) : { ok: true as const, value: [] };
    const transfers = await transfersOf(deps, p.bookingId);
    if (!decisions.ok || !transfers.ok) return "unreadable";
    for (const o of taken) {
      const standing = await duplicateStanding(deps.store, (id) => deps.store.listRefundsForPayment(id), o, all.value, decisions.value, transfers.value);
      if (standing === "unreadable") return standing;
      if (standing === "reopened" || (standing === "undecided" && !beside(o))) return "booking_paid_twice";
    }
  }
  const held = changesHold(p, changes);
  if (held || !changes || !deps.obligations) return held;
  // It could not be worked out just now. That passes, so a plan is not taken back for it.
  return (await workOutObligation(deps, p.bookingId)).state === "waiting" ? "change_not_worked_out" : null;
}

/** Reprice disputes and offsets only. A changed gross amount still requires refund review. */
async function checkedPayout(deps: PaymentSliceDeps, payout: MonthlyPayoutRecord): Promise<string | MonthlyPayoutRecord> {
  const payments = await deps.store.listPaymentsForPayout(payout.id);
  if (!payments.ok) return "payments_unreadable";
  const planned = new Set(payout.bookingPaymentIds);
  if (payments.value.length !== planned.size || payments.value.some((p) => !planned.has(p.id))) return "payments_changed";
  let owed = 0, gross = 0, net = 0;
  for (const p of payments.value) {
    if (!["succeeded", "partially_refunded", "disputed", "reversed"].includes(p.state) ||
        p.recipientPartyId !== payout.recipientPartyId || p.amount.currency !== payout.currency ||
        p.provider !== payout.provider || p.recipientRef !== payout.recipientRef) return "payments_changed";
    gross += plannedGrossMinor(p);
    net += netForRecipientMinor(p);
    const booking = await deps.store.loadBooking(p.bookingId);
    const refunds = await readRefunds(deps, p);
    if (!booking.ok || !booking.value || !refunds.ok) return "payments_unreadable";
    const held = await reviewOf(deps, p.bookingId, booking.value); if (held) return held === "unreadable" ? "payments_unreadable" : held;
    const refundWaits = refundHold(p, refunds.value);
    if (refundWaits) return refundWaits;
    const asks = transferHold(deps, p, refunds.value), unconfirmed = asks && (await asks);
    if (unconfirmed) return unconfirmed === "unreadable" ? "payments_unreadable" : unconfirmed;
    const twice = await bookingPaidTwice(deps, p);
    if (twice) return twice === "unreadable" ? "payments_unreadable" : twice;
    const amount = await available(deps, p);
    if (amount === null) return "payments_unreadable";
    owed += amount;
  }
  const balance = await deps.store.payoutBalance(payout.recipientPartyId, payout.currency, payout.id);
  if (!balance.ok) return "balance_unreadable";
  const amountMinor = owed + balance.value;
  if (!Number.isSafeInteger(amountMinor) || (payout.grossMinor == null ? net !== payout.amountMinor : gross !== payout.grossMinor)) return "payments_changed";
  if (amountMinor <= 0 || amountMinor < (payout.minimumMinor ?? 0)) return "carry_forward";
  return { ...payout, amountMinor, adjustmentMinor: balance.value };
}

/**
 * Make a planned payout that nobody has started to send `carried_forward` again, only as it was read. It gives up the
 * month's key, so no later plan uses this payout again: nobody can send it after this, and it keeps its history. The database
 * keeps the charges it gives up (`carried_payment_ids`, 4394), for the case that an older server had sent it.
 */
function takePlanBack(deps: PaymentSliceDeps, plan: Pick<MonthlyPayoutRecord, "id" | "updatedAt">): Promise<Write> {
  return deps.store.transitionPayout(plan.id, ["planned"], { state: "carried_forward", idempotencyKey: `taken-back:${plan.id}`, bookingPaymentIds: [], carryReason: "charges_changed", updatedAt: stampAfter(plan.updatedAt, deps.now()) },
    { failureCode: null, updatedAt: plan.updatedAt });
}

/**
 * Whether a plan stands: every charge it lists is in it, at the amounts it was planned for, and no other. A plan of an older
 * server has no gross amount, and is compared by what its Buddy was to get (checkedPayout does the same). Another month's
 * plan, a refund or a dispute may have got to one first. Then the plan is taken back, and only after that are the charges
 * it did get let go. A payout that was taken back is never planned or sent again, so a charge is only ever let go from a
 * payout that cannot leave, however late that write lands. Running the payout again finishes this for a worker that
 * stopped half-way.
 */
async function settlePlan(deps: PaymentSliceDeps, payoutId: string): Promise<"stands" | "taken_back" | "unsettled"> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const tied = await deps.store.listPaymentsForPayout(payoutId);
    const read = await deps.store.getPayout(payoutId);
    if (!tied.ok || !read.ok || !read.value) return "unsettled";
    const plan = read.value;
    if (plan.state === "carried_forward") {
      if (tied.value.length === 0) return "taken_back";
      for (const p of tied.value) {
        const freed = await deps.store.movePaymentToPayout(p, null, stampAfter(p.updatedAt, deps.now()));
        if (!freed.ok && !freed.conflict) return "unsettled";
      }
      continue;
    }
    const whole = tied.value.length === plan.bookingPaymentIds.length && tied.value.every((p) => plan.bookingPaymentIds.includes(p.id)) &&
      tied.value.reduce((sum, p) => sum + (plan.grossMinor == null ? netForRecipientMinor(p) : plannedGrossMinor(p)), 0) === (plan.grossMinor ?? plan.amountMinor);
    if (whole || plan.state !== "planned" || dispatchUncertain(plan)) return "stands";
    const back = await takePlanBack(deps, plan);
    if (!back.ok && !back.conflict) return "unsettled";
  }
  return "unsettled";
}

export interface PlanReportLine {
  readonly recipientPartyId: string;
  readonly currency: string;
  readonly amountMinor: number;
  readonly result: "planned" | "carried_forward" | "skipped";
  readonly reason: string | null;
  readonly payoutId: string | null;
  readonly paymentCount: number;
}

async function payoutEligibilityRefusal(
  deps: PaymentSliceDeps,
  payout: Pick<MonthlyPayoutRecord, "provider" | "recipientPartyId" | "recipientRef">,
): Promise<string | null> {
  if (payout.provider !== deps.provider.id) return "provider_mismatch";
  try {
    const profile = await deps.store.profileForParty(payout.recipientPartyId);
    if (!profile.ok) return "verification_unreadable";
    if (!profile.value) return "identity_removed";
    const verified = await deps.personVerified(profile.value);
    if (verified !== "verified") return verified === "unreadable" ? "verification_unreadable" : "recipient_not_verified";
  } catch {
    return "verification_unreadable";
  }
  try {
    const account = await deps.provider.validateRecipient(payout.recipientRef);
    if (account.status !== "ok" || account.value.recipientRef !== payout.recipientRef ||
      account.value.onboarding !== "verified" || account.value.payoutsEnabled !== true) {
      return "recipient_payouts_not_enabled";
    }
  } catch {
    return "recipient_payouts_not_enabled";
  }
  return null;
}

/** The database keeps this one charge out of any payout, in its own words where it has some. Nobody else's plan waits for that. */
const keptOut = (detail: string): IneligibleReason | null =>
  detail === WRITE_REFUSED ? "held_by_the_database" : detail === "duplicate_capture_reconciliation_required" ? detail : null;

const UNMARKED = (report: readonly PlanReportLine[]): SliceOutcome =>
  refusal(503, "degraded_unavailable", "A payment could not be marked as planned; planning stopped part-way and can be re-run.", { report });

/** PLAN the payouts for a period. Admin-triggered; idempotent per (recipient account, period, currency). `own`: the administrator's own bookings. They are planned like all others; why one is NOT is never said, because it can be a hold that the people of the booking must not know of (4406). */
export async function planMonthlyPayouts(deps: PaymentSliceDeps, policy: PayoutPolicy, period: string, own: ReadonlySet<string> = new Set()): Promise<SliceOutcome> {
  const bounds = periodBounds(period);
  if (!bounds) return refusal(400, "invalid_payload", "period must be YYYY-MM.");
  const now = deps.now();
  if (now < bounds.endExclusive) return refusal(409, "period_not_closed", "A month is paid out only after it has ended.");

  const unpaid = await deps.store.listUnpaidSucceededPayments(null);
  if (!unpaid.ok) return refusal(503, "degraded_unavailable", "Payments could not be read; nothing was planned.");

  const ineligible: Array<{ paymentId: string; reason: IneligibleReason }> = [];
  const amounts = new Map<string, number>();
  const groups = new Map<string, BookingPaymentRecord[]>();
  for (const p of unpaid.value) {
    const amount = await available(deps, p);
    if (amount === null || amount <= 0) { ineligible.push({ paymentId: p.id, reason: "not_settled" }); continue; }
    const b = await deps.store.loadBooking(p.bookingId);
    if (!b.ok || !b.value) { ineligible.push({ paymentId: p.id, reason: "booking_unreadable" }); continue; }
    const booking = b.value;
    const held = await reviewOf(deps, p.bookingId, booking); if (held) { ineligible.push({ paymentId: p.id, reason: held === "unreadable" ? "booking_unreadable" : held }); continue; }
    if (!booking.completedAt) { ineligible.push({ paymentId: p.id, reason: "not_completed" }); continue; }
    if (Date.parse(booking.completedAt) >= bounds.endExclusive.getTime()) { ineligible.push({ paymentId: p.id, reason: "completed_after_period" }); continue; }
    if (!booking.disputeWindowExpiresAt) { ineligible.push({ paymentId: p.id, reason: "finalisation_unknown" }); continue; }
    if (Date.parse(booking.disputeWindowExpiresAt) > now.getTime()) { ineligible.push({ paymentId: p.id, reason: "dispute_window_open" }); continue; }
    const refunds = await readRefunds(deps, p);
    if (!refunds.ok) { ineligible.push({ paymentId: p.id, reason: "booking_unreadable" }); continue; }
    const refundWaits = refundHold(p, refunds.value);
    if (refundWaits) { ineligible.push({ paymentId: p.id, reason: refundWaits }); continue; }
    const asks = transferHold(deps, p, refunds.value), unconfirmed = asks && (await asks);
    if (unconfirmed) { ineligible.push({ paymentId: p.id, reason: unconfirmed === "unreadable" ? "booking_unreadable" : unconfirmed }); continue; }
    const twice = await bookingPaidTwice(deps, p);
    if (twice) { ineligible.push({ paymentId: p.id, reason: twice === "unreadable" ? "booking_unreadable" : twice === "change_not_worked_out" ? "change_not_settled" : twice }); continue; }
    const settled = p.settlement?.settled.currency;
    if (settled && settled !== p.amount.currency) { ineligible.push({ paymentId: p.id, reason: "settled_in_other_currency" }); continue; }
    const key = `${p.recipientPartyId}\u0000${p.recipientRef}\u0000${p.amount.currency}\u0000${p.provider}`;
    amounts.set(p.id, amount);
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }

  // A won dispute can release money even if there are no new bookings.
  const credits = await deps.store.releasedPayoutCredits();
  if (!credits.ok) return refusal(503, "degraded_unavailable", "Released credits unreadable.");
  for (const c of credits.value) {
    const key = [c.recipientPartyId, c.recipientRef, c.currency, c.provider].join("\u0000");
    if (!groups.has(key)) groups.set(key, []);
  }
  const report: PlanReportLine[] = [];
  // A Buddy comes a second time when the database kept a charge of theirs out, for example for a review that was opened
  // just now. It stays out, their other charges are planned without it, and nobody else's plan waits for it.
  const queue = [...groups];
  const withoutIt = async (key: string, items: readonly BookingPaymentRecord[], out: BookingPaymentRecord, reason: IneligibleReason, payoutId: string): Promise<boolean> => {
    if (await settlePlan(deps, payoutId) === "unsettled") return false;
    const fresh = await deps.store.listUnpaidSucceededPayments(out.recipientPartyId); // the plan that was taken back let the others go
    if (!fresh.ok) return false;
    const rest: BookingPaymentRecord[] = [];
    for (const p of fresh.value.filter((f) => f.id !== out.id && items.some((x) => x.id === f.id))) {
      const amount = await available(deps, p);
      if (amount === null) return false;
      if (amount > 0) { amounts.set(p.id, amount); rest.push(p); }
    }
    ineligible.push({ paymentId: out.id, reason });
    queue.push([key, rest]);
    return true;
  };
  for (const [key, items] of queue) {
    const [recipientPartyId, recipientRef, currency, provider] = key.split("\u0000") as [string, string, string, string];
    const balance = await deps.store.payoutBalance(recipientPartyId, currency, null);
    if (!balance.ok) return refusal(503, "degraded_unavailable", "Balance unreadable.", { report });
    if (!items.length && balance.value <= 0) continue;
    const amountMinor = Math.max(0, items.reduce((n, p) => n + amounts.get(p.id)!, balance.value));
    if (!Number.isSafeInteger(amountMinor)) return refusal(409, "invalid_balance", "Balance requires review.");
    const base = { recipientPartyId, currency, amountMinor, paymentCount: items.length };

    // The buddy: verified, and payable by the provider.
    // Verification is a fact about a PERSON: the party leads back to one only
    // while the identity link exists. After an erasure there is nobody to verify,
    // so nothing is paid out (the balance stays on the pseudonymous party).
    const eligibilityRefusal = await payoutEligibilityRefusal(deps, { provider, recipientPartyId, recipientRef });
    if (eligibilityRefusal) {
      report.push({ ...base, result: "skipped", reason: eligibilityRefusal, payoutId: null });
      continue;
    }

    const idempotencyKey = `rab-payout:${recipientRef}:${period}:${currency}`;
    const existing = await deps.store.findPayoutByKey(idempotencyKey);
    if (!existing.ok) return refusal(503, "degraded_unavailable", "Payouts could not be read; planning stopped part-way and can be re-run.", { report });
    if (existing.value && existing.value.state !== "carried_forward") {
      // An earlier run may have stopped before it had marked every payment it planned: finish it, or take it back.
      // A payment that is in this payout by now is as it should be; one that is anywhere else, settlePlan sees.
      const { id, state, bookingPaymentIds } = existing.value;
      let out: { readonly p: BookingPaymentRecord; readonly why: IneligibleReason } | null = null;
      for (const p of items.filter((x) => state === "planned" && bookingPaymentIds.includes(x.id))) {
        const u = await deps.store.movePaymentToPayout(p, id, stampAfter(p.updatedAt, now));
        if (u.ok || u.conflict) continue;
        const why = keptOut(u.detail);
        if (!why) return UNMARKED(report);
        out = { p, why }; break;
      }
      if (out) { if (!await withoutIt(key, items, out.p, out.why, id)) return UNMARKED(report); continue; }
      const plan = state === "planned" ? await settlePlan(deps, id) : "stands";
      if (plan === "unsettled") return UNMARKED(report);
      report.push({ ...base, result: "skipped", reason: plan === "stands" ? `already_${state}` : "charges_changed", payoutId: id });
      continue;
    }

    const minimum = policy.minimumByCurrency[currency];
    const carryReason = minimum === undefined ? "payout_minimum_not_configured" : amountMinor < minimum ? "below_minimum" : amountMinor <= 0 ? "nothing_owed" : null;
    const nowIso = now.toISOString();
    const rec: MonthlyPayoutRecord = {
      id: existing.value?.id ?? deps.newId(),
      recipientPartyId,
      provider,
      period,
      currency,
      amountMinor,
      adjustmentMinor: balance.value,
      minimumMinor: minimum ?? null,
      grossMinor: items.reduce((sum, payment) => sum + plannedGrossMinor(payment), 0),
      state: carryReason ? "carried_forward" : "planned",
      idempotencyKey,
      payoutRef: null,
      recipientRef,
      bookingPaymentIds: carryReason ? [] : items.map((p) => p.id),
      holdReason: null,
      heldBy: null,
      heldAt: null,
      releasedBy: null,
      releasedAt: null,
      releaseReason: null,
      carryReason,
      failureCode: null,
      lastSnapshot: null,
      createdAt: existing.value?.createdAt ?? nowIso,
      updatedAt: existing.value ? stampAfter(existing.value.updatedAt, now) : nowIso,
    };
    const w = existing.value
      ? await deps.store.transitionPayout(rec.id, ["carried_forward"], rec, { failureCode: null, updatedAt: existing.value.updatedAt })
      : await deps.store.insertPayout(rec);
    if (!w.ok && !w.conflict) return refusal(503, "degraded_unavailable", "A payout could not be recorded; planning stopped part-way and can be re-run.", { report });
    // Another run recorded this month for this Buddy first. It is that run's plan, and the other Buddies are still to do.
    if (!w.ok) { report.push({ ...base, result: "skipped", reason: "planned_by_another_run", payoutId: existing.value?.id ?? null }); continue; }
    if (!carryReason) {
      let out: { readonly p: BookingPaymentRecord; readonly why: IneligibleReason } | null = null;
      for (const p of items) {
        const u = await deps.store.movePaymentToPayout(p, rec.id, stampAfter(p.updatedAt, now));
        // A conflict: not as this run read it. Another run of this month may have put it here, or it has changed. settlePlan sees which.
        if (u.ok || u.conflict) continue;
        const why = keptOut(u.detail);
        if (!why) return UNMARKED(report);
        out = { p, why }; break;
      }
      if (out) { if (!await withoutIt(key, items, out.p, out.why, rec.id)) return UNMARKED(report); continue; }
      const plan = await settlePlan(deps, rec.id);
      if (plan === "unsettled") return UNMARKED(report);
      if (plan === "taken_back") { report.push({ ...base, result: "skipped", reason: "charges_changed", payoutId: rec.id }); continue; }
    }
    report.push({ ...base, result: carryReason ? "carried_forward" : "planned", reason: carryReason, payoutId: rec.id });
  }
  const ofOwn = new Set(unpaid.value.filter((p) => own.has(p.bookingId)).map((p) => p.id)); return outcome(200, { period, report, ineligible: ineligible.filter((i) => !ofOwn.has(i.paymentId)) });
}

/** EXECUTE: request every planned (not held) payout of a period from the provider. `own` as in planMonthlyPayouts: a review, or a second payment, of the administrator's own booking reads "payments_changed". */
export async function executePlannedPayouts(deps: PaymentSliceDeps, payoutIds: readonly string[], own: ReadonlySet<string> = new Set()): Promise<SliceOutcome> { const said = (plan: MonthlyPayoutRecord, refusal: string) => sayRefusal(deps, plan, refusal, own);
  /** `unresolved` names what nobody knows or could book yet; it is absent when the result is the whole answer. */
  const results: Array<{ payoutId: string; result: string; unresolved?: string }> = [];
  for (const id of payoutIds) {
    const r = await deps.store.getPayout(id);
    if (!r.ok) { results.push({ payoutId: id, result: "unreadable" }); continue; }
    let payout = r.value;
    if (!payout) { results.push({ payoutId: id, result: "not_found" }); continue; }
    if (payout.state !== "planned") {
      // Running an ended payout again finishes what its last report left undone, and one that was taken back lets its charges go.
      const unsettled = payout.state !== "carried_forward" ? await settlePayout(deps, id) : await settlePlan(deps, id) === "unsettled" ? { unresolved: "payout_not_settled" } : null;
      results.push({ payoutId: id, result: `skipped_${payout.state}`, ...(unsettled && { unresolved: unsettled.unresolved }) });
      continue;
    }
    const open = { unresolved: "payout_outcome_unknown" };
    if (dispatchUncertain(payout)) { results.push({ payoutId: id, result: "outcome_unknown", ...open }); continue; }
    const started = deps.now().getTime();
    const eligibilityRefusal = await payoutEligibilityRefusal(deps, payout);
    if (eligibilityRefusal) { results.push({ payoutId: id, result: eligibilityRefusal }); continue; }
    // What Portava still owes this Buddy's balance at the provider goes back before they are paid from it. The amount owed
    // does not depend on it, so the payout is asked for even when that fee cannot go back now. The provider refuses it if
    // the balance is too small without the fee, and the charges are planned again next month.
    const losses = await deps.store.listUncoveredLosses(payout.recipientPartyId, payout.currency);
    for (const p of losses.ok ? losses.value : []) if (p.intentRef) await returnLossFee(deps, p.intentRef);
    await returnRefundFeesOwed(deps, payout.recipientPartyId, payout.currency);
    const checked = await checkedPayout(deps, payout);
    if (checked === "carry_forward") {
      // Free the charges so next month's earnings can clear a debt or meet the minimum.
      const canceled = await deps.store.transitionPayout(id, ["planned"], {
        state: "canceled", failureCode: "balance_below_minimum", updatedAt: deps.now().toISOString(),
      }, { failureCode: payout.failureCode, updatedAt: payout.updatedAt });
      const unsettled = canceled.ok ? await settlePayout(deps, id) : null;
      results.push({ payoutId: id, result: canceled.ok ? "carried_forward" : "changed_concurrently", ...(unsettled && { unresolved: unsettled.unresolved }) });
      continue;
    }
    // It can last, and the other charges of this payout have nothing to do with it. The plan is taken back, and the next one
    // leaves this charge out. What this administrator is told depends on the charges that the plan is about to let go.
    const without = async (why: string, plan: MonthlyPayoutRecord) => {
      const result = await said(plan, why), back = await takePlanBack(deps, plan);
      const settled = back.ok || back.conflict ? await settlePlan(deps, id) : "unsettled";
      results.push({ payoutId: id, result, ...(settled === "unsettled" && { unresolved: "payout_not_settled" }) });
    };
    if (checked === "refund_failed" || checked === "refund_incomplete" || checked === "transfer_not_confirmed" || checked === "segment_settlement_review" || checked === "booking_paid_twice" || checked === "change_not_settled" || checked === "change_money_kept") { await without(checked, payout); continue; }
    if (checked === "payments_changed") {
      // It holds other charges than it lists, or one was refunded since, so no run can ever send it as it was planned: the
      // plan is taken back, and the next one takes what is left of them. One that holds nothing stays, for Finance to look at.
      const tied = await deps.store.listPaymentsForPayout(id);
      if (tied.ok && tied.value.length > 0) {
        const plan = await settlePlan(deps, id);
        results.push({ payoutId: id, result: checked, ...(plan === "unsettled" && { unresolved: "payout_not_settled" }) });
        continue;
      }
    }
    if (typeof checked === "string") { results.push({ payoutId: id, result: await said(payout, checked) }); continue; }
    payout = checked;
    const askedAt = new Date(started).toISOString();
    const leaving = await deps.store.transitionPayout(id, ["planned"], {
      failureCode: NO_ANSWER, updatedAt: askedAt, amountMinor: payout.amountMinor, adjustmentMinor: payout.adjustmentMinor,
    }, { failureCode: payout.failureCode, updatedAt: payout.updatedAt });
    /** Whether the row still says that nobody knows: another run may have recorded the answer meanwhile. */
    const stillOpen = async () => {
      const now = await deps.store.getPayout(id);
      return now.ok && now.value && !dispatchUncertain(now.value) ? {} : open;
    };
    /** This run wrote the mark and knows that it sent nothing, so it takes it back, unless the row has been settled since. */
    const unmark = () => deps.store.transitionPayout(payout.id, ["planned"], { failureCode: null, updatedAt: payout.updatedAt }, { failureCode: NO_ANSWER, updatedAt: askedAt });
    const unsent = async (why: string) => {
      const pending = await stillOpen();
      results.push({ payoutId: id, result: "unresolved" in pending ? "outcome_unknown" : `retry_later:${why}`, ...pending });
    };
    if (!leaving.ok && OF_ONE_BOOKING.has(leaving.detail)) { await without(leaving.detail, payout); continue; }
    if (!leaving.ok && NOT_ALLOWED.has(leaving.detail)) { results.push({ payoutId: id, result: await said(payout, leaving.detail) }); continue; }
    if (!leaving.ok) { results.push({ payoutId: id, result: leaving.conflict ? "changed_concurrently" : "write_failed", ...(await stillOpen()) }); continue; }
    const since = await checkedPayout(deps, payout);
    if (typeof since === "string" || since.amountMinor !== payout.amountMinor) {
      await unmark();
      results.push({ payoutId: id, result: typeof since === "string" ? await said(payout, since) : "payments_changed", ...(await stillOpen()) });
      continue;
    }
    // Never send after the point at which an administrator can settle the marker.
    if (deps.now().getTime() < started || deps.now().getTime() - started >= KEY_KEPT_MS) { await unmark(); await unsent("clock_moved"); continue; }
    const res = await deps.provider.requestPayout({
      idempotencyKey: payout.idempotencyKey,
      kind: "payout",
      recipientRef: payout.recipientRef,
      amount: { amountMinor: payout.amountMinor, currency: payout.currency },
      reference: { kind: "rab_monthly_payout", id: payout.id },
    });
    const nowIso = deps.now().toISOString();
    if (res.status === "ok") {
      const w = await deps.store.transitionPayout(payout.id, ["planned"], { state: "requested", payoutRef: res.value.payoutRef, failureCode: null, updatedAt: nowIso });
      // A conflict here means somebody else recorded this payout. A failed write leaves the marker.
      results.push({ payoutId: id, ...(w.ok ? { result: "requested" } : w.conflict ? { result: "changed_concurrently" } : { result: "write_failed", ...open }) });
      continue;
    }
    // A definitive refusal releases this request. An ambiguous reply keeps the marker.
    if (res.status === "declined" || (res.status === "failed" && !res.retriable && res.reason !== "idempotency_conflict")) {
      const w = await deps.store.transitionPayout(payout.id, ["planned"], { state: "failed", failureCode: KEPT_REFUSALS.has(res.reason) ? res.reason : `payout_rejected:${res.reason}`, updatedAt: nowIso }, { failureCode: NO_ANSWER, updatedAt: askedAt });
      if (!w.ok) { results.push({ payoutId: id, result: w.conflict ? "changed_concurrently" : "write_failed", ...(await stillOpen()) }); continue; }
      const released = (await deps.store.releasePayoutPayments(payout.id, nowIso)).ok;
      // A payout that failed but whose payments could not be released must be SEEN: they would otherwise never be paid.
      results.push({ payoutId: id, ...(released ? { result: `failed:${res.reason}` } : { result: `failed:${res.reason}:payments_not_released`, unresolved: "payout_not_settled" }) });
      continue;
    }
    if (res.status === "unavailable" && NEVER_TAKEN.has(res.reason)) await unmark();
    await unsent(res.reason);
  }
  return outcome(200, { results });
}

/**
 * Admin HOLD of a planned payout (before it is requested), and RELEASE back to
 * planned. Compare-and-swap, and the ACTOR and the REASON are written in the
 * same single UPDATE as the state change, so a hold that happened always says
 * who placed it and why — and a refused transition records nothing.
 * A reason is required both ways (at least 5 characters).
 *
 * Only a payout that was never sent can be held. A planned row that carries the
 * dispatch marker may already be with the provider: its worker died, or the
 * answer was lost. Holding it would report as stopped money that may have left,
 * and the provider's own receipt would then arrive for a payout the books call
 * held. The hold compares the marker in the same UPDATE, so a hold and a
 * dispatch that race cannot both win. An uncertain payout waits for the
 * provider's signed event, or for payoutReconciliation.ts. No worker
 * asks for it again.
 */
export async function holdOrReleasePayout(
  deps: PaymentSliceDeps,
  input: { payoutId: string; action: "hold" | "release"; reason: string | null; actorUserId: string },
): Promise<SliceOutcome> {
  if (!input.reason || input.reason.trim().length < 5) {
    return refusal(400, "invalid_payload", `A ${input.action} needs a reason (at least 5 characters).`);
  }
  if (typeof input.actorUserId !== "string" || input.actorUserId.length === 0) return refusal(403, "forbidden", "No acting admin.");
  const r = await deps.store.getPayout(input.payoutId);
  if (!r.ok) return refusal(503, "degraded_unavailable", "The payout could not be read.");
  if (!r.value) return refusal(404, "not_found", "Payout not found.");
  const from: readonly MonthlyPayoutState[] = input.action === "hold" ? ["planned"] : ["held"];
  // A held payout can carry the marker too: 4394 put it on every payout held before it. Released, it would still never be sent.
  if (r.value.state === from[0] && r.value.payoutRef === null && r.value.failureCode === NO_ANSWER) return UNCERTAIN(r.value);
  const now = deps.now().toISOString();
  const reason = input.reason.trim();
  const w = await deps.store.transitionPayout(
    input.payoutId,
    from,
    input.action === "hold"
      ? { state: "held", holdReason: reason, heldBy: input.actorUserId, heldAt: now, updatedAt: now }
      : { state: "planned", releaseReason: reason, releasedBy: input.actorUserId, releasedAt: now, updatedAt: now },
    input.action === "hold" ? { failureCode: null } : undefined,
  );
  if (!w.ok) {
    if (!w.conflict) return refusal(503, "degraded_unavailable", "The payout could not be updated.");
    // Say why from the row as it is now: a dispatch may have claimed it between the read and the hold.
    const now2 = await deps.store.getPayout(input.payoutId);
    const current = now2.ok && now2.value ? now2.value : r.value;
    if (input.action === "hold" && dispatchUncertain(current)) return UNCERTAIN(current);
    return refusal(409, "payout_not_in_state", `Only a ${from[0]} payout can be ${input.action === "hold" ? "held" : "released"}.`, { state: current.state });
  }
  return outcome(200, { payoutId: input.payoutId, state: input.action === "hold" ? "held" : "planned" });
}

/** Planned, with the marker a dispatch writes before it asks the provider: it may have been paid. */
export function dispatchUncertain(payout: Pick<MonthlyPayoutRecord, "state" | "payoutRef" | "failureCode">): boolean {
  return payout.state === "planned" && payout.payoutRef === null && payout.failureCode === NO_ANSWER;
}

const UNCERTAIN = (payout: Pick<MonthlyPayoutRecord, "state" | "failureCode">): SliceOutcome =>
  refusal(409, "payout_outcome_unknown", "This payout may already be with the payment provider: it is marked as possibly sent and no answer was recorded. Nothing was changed. Wait for the provider event, or 23 hours after it was marked have an administrator settle it from the provider's records with reconcile-payout.", { state: payout.state, failureCode: payout.failureCode });

async function sayRefusal(deps: PaymentSliceDeps, plan: Pick<MonthlyPayoutRecord, "id" | "bookingPaymentIds">, refusal: string, own: ReadonlySet<string>): Promise<string> {
  if ((refusal !== "segment_settlement_review" && refusal !== "booking_paid_twice" && !refusal.startsWith("change_") && refusal !== "finance_answer_required" && !OF_ONE_BOOKING.has(refusal)) || own.size === 0) return refusal;
  const payments = await deps.store.listPaymentsForPayout(plan.id);
  // Another run may have let some of its charges go by now, and nobody can say from here whose they are.
  const known = payments.ok && plan.bookingPaymentIds.every((id) => payments.value.some((p) => p.id === id)) ? payments.value : null;
  return known && !known.some((p) => own.has(p.bookingId)) ? refusal : "payments_changed";
}

/** Is Finance still looking at this booking: in the review both people see, or in a hold that only administrators see (4406)? */
async function reviewOf(deps: PaymentSliceDeps, bookingId: string, booking: BookingForPayment): Promise<"segment_settlement_review" | "unreadable" | null> {
  if (booking.settlementHold) return "segment_settlement_review";
  const internal = await deps.store.internalHold(bookingId);
  return !internal.ok ? "unreadable" : internal.value ? "segment_settlement_review" : null;
}
