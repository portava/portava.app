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
 * plan: nothing was paid after all.
 *
 * ── ELIGIBILITY OF ONE PAYMENT (every clause is a refusal reason) ───────────
 *   completed       the booking has `completed_at`, before the period's end
 *   finalised       its dispute window has CLOSED (`dispute_window_expires_at`
 *                   in the past). Unknown is not closed.
 *   settled         the payment is `succeeded` or `partially_refunded` — not
 *                   disputed, reversed or fully refunded — and has no refund
 *                   still pending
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
import { outcome, refusal, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import type { BookingPaymentRecord, MonthlyPayoutRecord, MonthlyPayoutState } from "./model.js";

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
  | "commission_rehearsal"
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

async function paymentEligibilityRefusal(
  deps: PaymentSliceDeps, payment: BookingPaymentRecord, endExclusive: Date, now: Date,
): Promise<IneligibleReason | null> {
  if ((payment.state !== "succeeded" && payment.state !== "partially_refunded") ||
      payment.failureReason === "dispute_amount_unverified" || !(payment.amountCapturedMinor > payment.amountRefundedMinor)) return "not_settled";
  const held = await deps.store.holdsBookingCommission(payment.bookingId);
  if (!held.ok) return "booking_unreadable";
  if (held.value) return "commission_rehearsal";
  const read = await deps.store.loadBooking(payment.bookingId);
  if (!read.ok || !read.value) return "booking_unreadable";
  const booking = read.value;
  if (booking.status !== "completed" || !booking.completedAt) return "not_completed";
  const completed = Date.parse(booking.completedAt);
  if (!Number.isFinite(completed) || completed >= endExclusive.getTime()) return "completed_after_period";
  const closes = Date.parse(booking.disputeWindowExpiresAt ?? "");
  if (!Number.isFinite(closes)) return "finalisation_unknown";
  if (closes > now.getTime()) return "dispute_window_open";
  const refunds = await deps.store.listRefundsForPayment(payment.id);
  if (!refunds.ok) return "booking_unreadable";
  let successful = 0;
  for (const refund of refunds.value) {
    if (refund.state === "requested" || refund.state === "pending") return "refund_pending";
    if (refund.state !== "succeeded") continue;
    if (refund.amountMinor === null || !Number.isSafeInteger(refund.amountMinor) || refund.amountMinor <= 0 ||
        refund.currency !== payment.amount.currency) return "refund_pending";
    successful += refund.amountMinor;
  }
  if (!Number.isSafeInteger(successful) || successful > payment.amountRefundedMinor) return "refund_pending";
  const settlement = payment.settlement;
  if (!settlement?.settled.currency) return "not_settled";
  if (settlement.settled.currency !== payment.amount.currency ||
      (settlement.providerFee?.paidBy === "recipient" && settlement.providerFee.amount.currency !== payment.amount.currency)) return "settled_in_other_currency";
  return null;
}

/** PLAN the payouts for a period. Admin-triggered; idempotent per (recipient account, period, currency). */
export async function planMonthlyPayouts(deps: PaymentSliceDeps, policy: PayoutPolicy, period: string): Promise<SliceOutcome> {
  const bounds = periodBounds(period);
  if (!bounds) return refusal(400, "invalid_payload", "period must be YYYY-MM.");
  const now = deps.now();
  if (now < bounds.endExclusive) return refusal(409, "period_not_closed", "A month is paid out only after it has ended.");

  const unpaid = await deps.store.listUnpaidSucceededPayments(null);
  if (!unpaid.ok) return refusal(503, "degraded_unavailable", "Payments could not be read; nothing was planned.");

  const ineligible: Array<{ paymentId: string; reason: IneligibleReason }> = [];
  const groups = new Map<string, BookingPaymentRecord[]>();
  for (const p of unpaid.value) {
    const reason = await paymentEligibilityRefusal(deps, p, bounds.endExclusive, now);
    if (reason) { ineligible.push({ paymentId: p.id, reason }); continue; }
    const key = `${p.recipientPartyId}\u0000${p.recipientRef}\u0000${p.amount.currency}\u0000${p.provider}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }

  const report: PlanReportLine[] = [];
  for (const [key, items] of groups) {
    const [recipientPartyId, recipientRef, currency, provider] = key.split("\u0000") as [string, string, string, string];
    const amountMinor = items.reduce((n, p) => n + netForRecipientMinor(p), 0);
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
  return outcome(200, { period, report, ineligible });
}

/** A provider may already have accepted a request whose reference could not be saved.
 * Keep the original payment reservations on every refusal, for signed webhook recovery. */
async function reservedPayoutRefusal(deps: PaymentSliceDeps, payout: MonthlyPayoutRecord): Promise<string | null> {
  const bounds = periodBounds(payout.period);
  const ids = new Set(payout.bookingPaymentIds);
  if (!bounds || !ids.size || ids.size !== payout.bookingPaymentIds.length) return "payout_reservation_changed";
  const reserved = await deps.store.listReservedPayoutPayments(payout.id);
  if (!reserved.ok) return "payout_payments_unreadable";
  const cleared = new Map<string, BookingPaymentRecord>();
  for (const payment of reserved.value) {
    if (!ids.delete(payment.id) || payment.payoutId !== payout.id || payment.provider !== payout.provider ||
        payment.recipientPartyId !== payout.recipientPartyId || payment.recipientRef !== payout.recipientRef ||
        payment.amount.currency !== payout.currency) return "payout_reservation_changed";
    if (payment.state !== "succeeded" && payment.state !== "partially_refunded") return "not_settled";
    if (!payment.intentRef) return "dispute_clearance_unavailable";
    try {
      const proof = await deps.provider.getIntentDisputeClearance({
        intent: { intentRef: payment.intentRef, chargeModel: payment.chargeModel, recipientRef: payment.recipientRef },
      });
      if (proof.status !== "ok") return "dispute_clearance_unavailable";
      if (proof.value !== "clear") return "provider_dispute";
    } catch {
      return "dispute_clearance_unavailable";
    }
    cleared.set(payment.id, payment);
  }
  if (ids.size) return "payout_reservation_changed";
  // Network clearance may take time. Use the funds, refunds and bookings as they
  // stand after those responses, and verify they still belong to the cleared intents.
  const current = await deps.store.listReservedPayoutPayments(payout.id);
  if (!current.ok) return "payout_payments_unreadable";
  let amount = 0;
  const now = deps.now();
  if (now < bounds.endExclusive) return "period_not_closed";
  for (const payment of current.value) {
    const previous = cleared.get(payment.id);
    if (!previous || payment.intentRef !== previous.intentRef || payment.provider !== previous.provider ||
        payment.recipientRef !== previous.recipientRef || payment.recipientPartyId !== previous.recipientPartyId ||
        payment.chargeModel !== previous.chargeModel || payment.bookingId !== previous.bookingId ||
        payment.amount.currency !== payout.currency || payment.payoutId !== payout.id) return "payout_reservation_changed";
    cleared.delete(payment.id);
    const refusal = await paymentEligibilityRefusal(deps, payment, bounds.endExclusive, now);
    if (refusal) return refusal;
    amount += netForRecipientMinor(payment);
  }
  if (cleared.size) return "payout_reservation_changed";
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount !== payout.amountMinor) return "payout_amount_changed";
  return null;
}

/** EXECUTE: request every planned (not held) payout of a period from the provider. */
export async function executePlannedPayouts(deps: PaymentSliceDeps, payoutIds: readonly string[]): Promise<SliceOutcome> {
  const results: Array<{ payoutId: string; result: string }> = [];
  for (const id of payoutIds) {
    const r = await deps.store.getPayout(id);
    if (!r.ok) { results.push({ payoutId: id, result: "unreadable" }); continue; }
    const payout = r.value;
    if (!payout) { results.push({ payoutId: id, result: "not_found" }); continue; }
    if (payout.state !== "planned") { results.push({ payoutId: id, result: `skipped_${payout.state}` }); continue; }
    const eligibilityRefusal = await payoutEligibilityRefusal(deps, payout);
    if (eligibilityRefusal) { results.push({ payoutId: id, result: eligibilityRefusal }); continue; }
    const fundsRefusal = await reservedPayoutRefusal(deps, payout);
    if (fundsRefusal) { results.push({ payoutId: id, result: fundsRefusal }); continue; }
    // An operator hold or a recovered provider event may land while checking the payments.
    const current = await deps.store.getPayout(id);
    if (!current.ok || !current.value) { results.push({ payoutId: id, result: "unreadable" }); continue; }
    if (current.value.state !== "planned") { results.push({ payoutId: id, result: `skipped_${current.value.state}` }); continue; }
    if (current.value.updatedAt !== payout.updatedAt || current.value.payoutRef !== null) {
      results.push({ payoutId: id, result: "changed_concurrently" }); continue;
    }
    const claim = await deps.store.claimPayoutDispatch(payout.id, payout.updatedAt, deps.now());
    if (!claim.ok) { results.push({ payoutId: id, result: "dispatch_unavailable" }); continue; }
    if (claim.value !== "first" && claim.value !== "retry") { results.push({ payoutId: id, result: claim.value }); continue; }
    const res = await deps.provider.requestPayout({
      idempotencyKey: payout.idempotencyKey,
      kind: "payout",
      recipientRef: payout.recipientRef,
      amount: { amountMinor: payout.amountMinor, currency: payout.currency },
      reference: { kind: "rab_monthly_payout", id: payout.id },
    });
    const nowIso = deps.now().toISOString();
    if (res.status === "ok") {
      const snapshot = res.value;
      if (res.provider !== payout.provider || snapshot.livemode !== false || snapshot.kind !== "payout" || !snapshot.payoutRef ||
          snapshot.recipientRef !== payout.recipientRef || snapshot.amount.currency !== payout.currency ||
          snapshot.amount.amountMinor !== payout.amountMinor || snapshot.reference?.kind !== "rab_monthly_payout" ||
          snapshot.reference.id !== payout.id) {
        results.push({ payoutId: id, result: "payout_acknowledgment_unverified" }); continue;
      }
      const w = await deps.store.transitionPayout(payout.id, ["planned"], { state: "requested", payoutRef: res.value.payoutRef, updatedAt: nowIso });
      results.push({ payoutId: id, result: w.ok ? "requested" : w.conflict ? "changed_concurrently" : "write_failed" });
      continue;
    }
    if ((res.status === "failed" && !res.retriable) || res.status === "declined") {
      // A refusal after an earlier ambiguous send cannot prove that no transfer exists.
      if (claim.value === "retry" || res.provider !== payout.provider) { results.push({ payoutId: id, result: "dispatch_outcome_unconfirmed" }); continue; }
      const w = await deps.store.transitionPayout(payout.id, ["planned"], { state: "failed", failureCode: res.reason, updatedAt: nowIso });
      let released = w.ok;
      if (w.ok) {
        for (const pid of payout.bookingPaymentIds) {
          const u = await deps.store.updatePayment(pid, { payoutId: null, updatedAt: nowIso });
          if (!u.ok) released = false;
        }
      }
      // A payout that failed but whose payments could not be released must be SEEN: they would otherwise never be paid.
      results.push({ payoutId: id, result: released ? `failed:${res.reason}` : `failed:${res.reason}:payments_not_released` });
      continue;
    }
    results.push({ payoutId: id, result: `retry_later:${res.reason}` });
  }
  return outcome(200, { results });
}

/**
 * Admin HOLD of a planned payout (before it is requested), and RELEASE back to
 * planned. Compare-and-swap, and the ACTOR and the REASON are written in the
 * same single UPDATE as the state change, so a hold that happened always says
 * who placed it and why — and a refused transition records nothing.
 * A reason is required both ways (at least 5 characters).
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
  const now = deps.now().toISOString();
  const reason = input.reason.trim();
  const w = await deps.store.transitionPayout(
    input.payoutId,
    from,
    input.action === "hold"
      ? { state: "held", holdReason: reason, heldBy: input.actorUserId, heldAt: now, updatedAt: now }
      : { state: "planned", releaseReason: reason, releasedBy: input.actorUserId, releasedAt: now, updatedAt: now },
  );
  if (!w.ok) {
    return w.conflict
      ? refusal(409, "payout_not_in_state", `Only a ${from[0]} payout can be ${input.action === "hold" ? "held" : "released"}.`, { state: r.value.state })
      : refusal(503, "degraded_unavailable", "The payout could not be updated.");
  }
  return outcome(200, { payoutId: input.payoutId, state: input.action === "hold" ? "held" : "planned" });
}
