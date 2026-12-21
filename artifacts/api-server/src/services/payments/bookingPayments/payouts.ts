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
 *            are marked as included (so no payment is ever planned twice). A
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
import { outcome, refusal, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import type { BookingForPayment, BookingPaymentRecord, MonthlyPayoutRecord, MonthlyPayoutState, RefundRecord } from "./model.js";
import { settlePayout } from "./payoutSettlement.js";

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
  | "settled_in_other_currency"
  | "booking_unreadable";

/** What remains on the buddy's provider balance from one payment: captured − fee − provider fee − (refunded − fee refunded). */
export function netForRecipientMinor(p: BookingPaymentRecord): number {
  const providerFee =
    p.settlement?.providerFee && p.settlement.providerFee.paidBy === "recipient" && p.settlement.providerFee.amount.currency === p.amount.currency
      ? p.settlement.providerFee.amount.amountMinor
      : 0;
  return p.amountCapturedMinor - p.platformFeeCollectedMinor - providerFee - (p.amountRefundedMinor - p.platformFeeRefundedMinor);
}

/**
 * Written to a payout's `failureCode` before it is sent, and replaced by whatever the provider answers. A row that still
 * says it counts as possibly sent: no refund and no hold may cross it. No worker resends an unanswered request.
 *
 * `updatedAt` beside it says when the provider was first asked. Both are written just before the request, and taken back
 * only when the first request was turned away. A run that stopped or died in between leaves them for Finance: nobody else
 * can tell that from a lost answer.
 */
const NO_ANSWER = "no_answer_recorded";

/**
 * How long after the first asking the same key still asks about the same payout. Stripe removes keys "after they're at
 * least 24 hours old" (docs.stripe.com/api/idempotent_requests); the hour covers the two clocks. Past it the request
 * would be a new one: it could pay again, and its refusal would say nothing about the first.
 */
const KEY_KEPT_MS = 23 * 3_600_000;

/** Answers the payment guard or the provider gives before a request is taken: nothing was sent, so no outcome is open. */
const NEVER_TAKEN: ReadonlySet<string> = new Set<UnavailableReason>(["rate_limited", "market_not_enabled", "unsupported_market", "unsupported_currency", "charge_model_not_supported",
  "capability_not_supported", "payments_disabled", "provider_not_registered", "provider_not_certified", "fake_not_permitted", "key_absent", "unknown_key_prefix", "live_key_not_allowed"]);

/** This payout has left the Buddy's provider balance, is leaving it, or may have. */
export function payoutMayHaveLeft(payout: Pick<MonthlyPayoutRecord, "state" | "payoutRef" | "failureCode">): boolean {
  return ["requested", "pending", "in_transit", "paid"].includes(payout.state) || (payout.payoutRef === null && payout.failureCode === NO_ANSWER);
}

// A loss already debits the journal. Only the still available portion of
// this charge can enter a plan. An excess loss is in rab_payout_balance.
function availableMinor(p: BookingPaymentRecord, evidence: import("./disputeEvidence.js").DisputeEvidence): number {
  let net = netForRecipientMinor(p), held = 0;
  for (const { accepted, reconcile } of Object.values(evidence)) {
    if (reconcile || !accepted || accepted.currency !== p.amount.currency) return 0;
    if (accepted.state === "lost") net -= accepted.amountMinor;
    else if (accepted.state !== "won") held += accepted.amountMinor;
  }
  return Math.max(0, net - held);
}

async function available(deps: PaymentSliceDeps, p: BookingPaymentRecord): Promise<number | null> {
  if (p.state === "succeeded" || p.state === "partially_refunded") return netForRecipientMinor(p);
  if (p.state !== "disputed" && p.state !== "reversed") return 0;
  const evidence = await deps.store.readDisputeEvidence(p.id);
  if (!evidence.ok) return null;
  return Object.keys(evidence.value).length ? availableMinor(p, evidence.value) : 0;
}

/** A refund of this charge that its own total does not show yet: asked for, on its way, or confirmed and not booked. */
function refundUnbooked(p: BookingPaymentRecord, refunds: readonly RefundRecord[]): boolean {
  if (refunds.some((r) => r.state === "requested" || r.state === "pending")) return true;
  const confirmed = refunds.reduce((n, r) => n + (r.state === "succeeded" ? r.amountMinor ?? p.amountCapturedMinor : 0), 0);
  return confirmed > p.amountRefundedMinor;
}

/** Reprice disputes and offsets only. A changed gross amount still requires refund review. */
async function checkedPayout(deps: PaymentSliceDeps, payout: MonthlyPayoutRecord): Promise<string | MonthlyPayoutRecord> {
  const payments = await deps.store.listPaymentsForPayout(payout.id);
  if (!payments.ok) return "payments_unreadable";
  const planned = new Set(payout.bookingPaymentIds);
  if (payments.value.length !== planned.size || payments.value.some((p) => !planned.has(p.id))) return "payments_changed";
  let owed = 0, gross = 0;
  for (const p of payments.value) {
    if (!["succeeded", "partially_refunded", "disputed", "reversed"].includes(p.state) ||
        p.recipientPartyId !== payout.recipientPartyId || p.amount.currency !== payout.currency ||
        p.provider !== payout.provider || p.recipientRef !== payout.recipientRef) return "payments_changed";
    gross += netForRecipientMinor(p);
    const booking = await deps.store.loadBooking(p.bookingId);
    const refunds = await deps.store.listRefundsForPayment(p.id);
    if (!booking.ok || !booking.value || !refunds.ok) return "payments_unreadable";
    const held = await reviewOf(deps, p.bookingId, booking.value); if (held) return held === "unreadable" ? "payments_unreadable" : held;
    if (refundUnbooked(p, refunds.value)) return "refund_pending";
    const amount = await available(deps, p);
    if (amount === null) return "payments_unreadable";
    owed += amount;
  }
  const balance = await deps.store.payoutBalance(payout.recipientPartyId, payout.currency, payout.id);
  if (!balance.ok) return "balance_unreadable";
  const amountMinor = owed + balance.value;
  if (!Number.isSafeInteger(amountMinor) || gross !== (payout.grossMinor ?? payout.amountMinor)) return "payments_changed";
  if (amountMinor <= 0 || amountMinor < (payout.minimumMinor ?? 0)) return "carry_forward";
  return { ...payout, amountMinor, adjustmentMinor: balance.value };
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
    const refunds = await deps.store.listRefundsForPayment(p.id);
    if (!refunds.ok) { ineligible.push({ paymentId: p.id, reason: "booking_unreadable" }); continue; }
    if (refundUnbooked(p, refunds.value)) { ineligible.push({ paymentId: p.id, reason: "refund_pending" }); continue; }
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
  for (const [key, items] of groups) {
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
      // An earlier run stopped before it had marked every payment it planned. Left unmarked, one would be paid again next month.
      for (const p of items.filter((x) => existing.value!.state === "planned" && existing.value!.bookingPaymentIds.includes(x.id))) {
        const u = await deps.store.updatePayment(p.id, { payoutId: existing.value.id, updatedAt: now.toISOString() });
        if (!u.ok) return refusal(503, "degraded_unavailable", "A payment could not be marked as planned; planning stopped part-way and can be re-run.", { report });
      }
      report.push({ ...base, result: "skipped", reason: `already_${existing.value.state}`, payoutId: existing.value.id });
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
      grossMinor: items.reduce((sum, payment) => sum + netForRecipientMinor(payment), 0),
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
      updatedAt: nowIso,
    };
    const w = existing.value
      ? await deps.store.transitionPayout(rec.id, ["carried_forward"], rec)
      : await deps.store.insertPayout(rec);
    if (!w.ok) return refusal(503, "degraded_unavailable", "A payout could not be recorded; planning stopped part-way and can be re-run.", { report });
    if (!carryReason) {
      for (const p of items) {
        const u = await deps.store.updatePayment(p.id, { payoutId: rec.id, updatedAt: nowIso });
        if (!u.ok) return refusal(503, "degraded_unavailable", "A payment could not be marked as planned; planning stopped part-way and can be re-run.", { report });
      }
    }
    report.push({ ...base, result: carryReason ? "carried_forward" : "planned", reason: carryReason, payoutId: rec.id });
  }
  const ofOwn = new Set(unpaid.value.filter((p) => own.has(p.bookingId)).map((p) => p.id)); return outcome(200, { period, report, ineligible: ineligible.filter((i) => !ofOwn.has(i.paymentId)) });
}

/** EXECUTE: request every planned (not held) payout of a period from the provider. `own` as in planMonthlyPayouts: a review on the administrator's own booking reads "payments_changed". */
export async function executePlannedPayouts(deps: PaymentSliceDeps, payoutIds: readonly string[], own: ReadonlySet<string> = new Set()): Promise<SliceOutcome> { const said = (id: string, refusal: string) => sayRefusal(deps, id, refusal, own);
  /** `unresolved` names what nobody knows or could book yet; it is absent when the result is the whole answer. */
  const results: Array<{ payoutId: string; result: string; unresolved?: string }> = [];
  for (const id of payoutIds) {
    const r = await deps.store.getPayout(id);
    if (!r.ok) { results.push({ payoutId: id, result: "unreadable" }); continue; }
    let payout = r.value;
    if (!payout) { results.push({ payoutId: id, result: "not_found" }); continue; }
    if (payout.state !== "planned") {
      // Running an ended payout again finishes what its last report left undone.
      const unsettled = await settlePayout(deps, id);
      results.push({ payoutId: id, result: `skipped_${payout.state}`, ...(unsettled && { unresolved: unsettled.unresolved }) });
      continue;
    }
    const open = { unresolved: "payout_outcome_unknown" };
    if (dispatchUncertain(payout)) { results.push({ payoutId: id, result: "outcome_unknown", ...open }); continue; }
    const started = deps.now().getTime();
    const eligibilityRefusal = await payoutEligibilityRefusal(deps, payout);
    if (eligibilityRefusal) { results.push({ payoutId: id, result: eligibilityRefusal }); continue; }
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
    if (typeof checked === "string") { results.push({ payoutId: id, result: await said(id, checked) }); continue; }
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
    if (!leaving.ok) { results.push({ payoutId: id, result: leaving.conflict ? "changed_concurrently" : "write_failed", ...(await stillOpen()) }); continue; }
    const since = await checkedPayout(deps, payout);
    if (typeof since === "string" || since.amountMinor !== payout.amountMinor) {
      const cleared = await deps.store.transitionPayout(id, ["planned"], { failureCode: null }, { failureCode: NO_ANSWER, updatedAt: askedAt });
      results.push({ payoutId: id, result: typeof since === "string" ? await said(id, since) : "payments_changed", ...(!cleared.ok && open) });
      continue;
    }
    // Never send after the point at which Finance can resolve the marker.
    if (deps.now().getTime() < started || deps.now().getTime() - started >= KEY_KEPT_MS) { results.push({ payoutId: id, result: "outcome_unknown", ...open }); continue; }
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
      const w = await deps.store.transitionPayout(payout.id, ["planned"], { state: "failed", failureCode: res.reason, updatedAt: nowIso }, { failureCode: NO_ANSWER, updatedAt: askedAt });
      if (!w.ok) { results.push({ payoutId: id, result: w.conflict ? "changed_concurrently" : "write_failed", ...(await stillOpen()) }); continue; }
      const released = (await deps.store.releasePayoutPayments(payout.id, nowIso)).ok;
      // A payout that failed but whose payments could not be released must be SEEN: they would otherwise never be paid.
      results.push({ payoutId: id, ...(released ? { result: `failed:${res.reason}` } : { result: `failed:${res.reason}:payments_not_released`, unresolved: "payout_not_settled" }) });
      continue;
    }
    // Turned away at the first asking: nothing was sent, so the mark comes off, unless somebody has asked since.
    if (res.status === "unavailable" && NEVER_TAKEN.has(res.reason)) {
      await deps.store.transitionPayout(payout.id, ["planned"], { failureCode: null, updatedAt: payout.updatedAt }, { failureCode: NO_ANSWER, updatedAt: askedAt });
    }
    const pending = await stillOpen();
    results.push({ payoutId: id, result: "unresolved" in pending ? "outcome_unknown" : `retry_later:${res.reason}`, ...pending });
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
 * dispatch that race cannot both win. An uncertain payout is reconciled first:
 * running it again asks under the same key and records the provider's real
 * answer without paying twice, and the provider's signed event does the same.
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
  if (input.action === "hold" && dispatchUncertain(r.value)) return UNCERTAIN(r.value);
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
  refusal(409, "payout_outcome_unknown", "This payout may already be with the payment provider: it was sent and no answer was recorded. Nothing was held. Wait for the provider event or use resolve-payout with verified evidence after 23 hours.", { state: payout.state, failureCode: payout.failureCode });

// The authenticated administrator attests to the provider's final answer.
// Wait out the dispatch worker's maximum send window before releasing funds.
export async function resolvePayout(deps: PaymentSliceDeps, id: string, actor: string, input: {
  outcome?: unknown; reference?: unknown; reason?: unknown;
}): Promise<SliceOutcome> {
  const reference = typeof input.reference === "string" ? input.reference.trim() : "";
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  const state = input.outcome;
  if (!actor.trim() || !/^[\w.:-]{1,255}$/.test(reference) || reason.length < 5 || reason.length > 2000 ||
      (state !== "paid" && state !== "failed")) {
    return refusal(400, "invalid_payload", "Supply paid or failed, a provider reference and a verification reason.");
  }
  const read = await deps.store.getPayout(id);
  if (!read.ok) return refusal(503, "degraded_unavailable", "Cannot read payout.");
  const p = read.value;
  if (!p) return refusal(404, "not_found", "Unknown payout.");
  if (p.resolution) {
    if (p.resolution.reference !== reference || p.resolution.outcome !== state || p.state !== state)
      return refusal(409, "resolution_conflict", "Recorded payout differs.");
  } else {
    const now = deps.now();
    if (!dispatchUncertain(p) || !(now.getTime() - Date.parse(p.updatedAt) >= KEY_KEPT_MS))
      return refusal(409, "payout_not_resolvable", "Only an unanswered dispatch past the send window can be resolved.");
    const at = now.toISOString();
    const write = await deps.store.transitionPayout(id, ["planned"], {
      state, payoutRef: reference, updatedAt: at, failureCode: null,
      resolution: { outcome: state, reference, actor, at, reason },
    }, { failureCode: NO_ANSWER, updatedAt: p.updatedAt });
    if (!write.ok) return refusal(write.conflict ? 409 : 503, "resolution_failed", "Recheck payout and provider reference.");
  }
  const unsettled = await settlePayout(deps, id);
  return unsettled ? refusal(503, unsettled.unresolved, unsettled.detail) : outcome(200, { payoutId: id, state });
}

async function sayRefusal(deps: PaymentSliceDeps, payoutId: string, refusal: string, own: ReadonlySet<string>): Promise<string> {
  if (refusal !== "segment_settlement_review" || own.size === 0) return refusal;
  const payments = await deps.store.listPaymentsForPayout(payoutId);
  return payments.ok && !payments.value.some((p) => own.has(p.bookingId)) ? refusal : "payments_changed";
}

/** Is Finance still looking at this booking: in the review both people see, or in a hold that only administrators see (4406)? */
async function reviewOf(deps: PaymentSliceDeps, bookingId: string, booking: BookingForPayment): Promise<"segment_settlement_review" | "unreadable" | null> {
  if (booking.settlementHold) return "segment_settlement_review";
  const internal = await deps.store.internalHold(bookingId);
  return !internal.ok ? "unreadable" : internal.value ? "segment_settlement_review" : null;
}
