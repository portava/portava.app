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
import type { UnavailableReason } from "../PaymentProvider.js";
import { outcome, refusal, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import type { BookingPaymentRecord, MonthlyPayoutRecord, MonthlyPayoutState, RefundRecord } from "./model.js";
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
 * says it counts as possibly sent: no refund and no hold may cross it. The same key asks again without paying twice,
 * while the provider keeps it.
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

/** A refund of this charge that its own total does not show yet: asked for, on its way, or confirmed and not booked. */
function refundUnbooked(p: BookingPaymentRecord, refunds: readonly RefundRecord[]): boolean {
  if (refunds.some((r) => r.state === "requested" || r.state === "pending")) return true;
  const confirmed = refunds.reduce((n, r) => n + (r.state === "succeeded" ? r.amountMinor ?? p.amountCapturedMinor : 0), 0);
  return confirmed > p.amountRefundedMinor;
}

/**
 * Why a planned payout is no longer what its payments leave, or null. A refund, a dispute or a Finance review may have
 * landed since the plan. The old amount would then come out of the Buddy's other earnings, so it is not sent. The
 * payout stays planned, for Finance to see: it may have reached the provider before a reply was lost, and only the
 * provider's own event can say so.
 */
async function payoutChangedSincePlan(deps: PaymentSliceDeps, payout: MonthlyPayoutRecord): Promise<string | null> {
  const payments = await deps.store.listPaymentsForPayout(payout.id);
  if (!payments.ok) return "payments_unreadable";
  const planned = new Set(payout.bookingPaymentIds);
  if (payments.value.length !== planned.size || payments.value.some((p) => !planned.has(p.id))) return "payments_changed";
  let owed = 0;
  for (const p of payments.value) {
    if (p.state !== "succeeded" && p.state !== "partially_refunded") return "payments_changed";
    const booking = await deps.store.loadBooking(p.bookingId);
    const refunds = await deps.store.listRefundsForPayment(p.id);
    if (!booking.ok || !booking.value || !refunds.ok) return "payments_unreadable";
    if (booking.value.settlementHold) return "segment_settlement_review";
    if (refundUnbooked(p, refunds.value)) return "refund_pending";
    owed += netForRecipientMinor(p);
  }
  return owed === payout.amountMinor ? null : "payments_changed";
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
    if (p.state !== "succeeded" && p.state !== "partially_refunded") { ineligible.push({ paymentId: p.id, reason: "not_settled" }); continue; }
    const b = await deps.store.loadBooking(p.bookingId);
    if (!b.ok || !b.value) { ineligible.push({ paymentId: p.id, reason: "booking_unreadable" }); continue; }
    const booking = b.value;
    if (booking.settlementHold) { ineligible.push({ paymentId: p.id, reason: "segment_settlement_review" }); continue; }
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

/** EXECUTE: request every planned (not held) payout of a period from the provider. */
export async function executePlannedPayouts(deps: PaymentSliceDeps, payoutIds: readonly string[]): Promise<SliceOutcome> {
  /** `unresolved` names what nobody knows or could book yet; it is absent when the result is the whole answer. */
  const results: Array<{ payoutId: string; result: string; unresolved?: string }> = [];
  for (const id of payoutIds) {
    const r = await deps.store.getPayout(id);
    if (!r.ok) { results.push({ payoutId: id, result: "unreadable" }); continue; }
    const payout = r.value;
    if (!payout) { results.push({ payoutId: id, result: "not_found" }); continue; }
    if (payout.state !== "planned") {
      // Running an ended payout again finishes what its last report left undone.
      const unsettled = await settlePayout(deps, id);
      results.push({ payoutId: id, result: `skipped_${payout.state}`, ...(unsettled && { unresolved: unsettled.unresolved }) });
      continue;
    }
    // Asked for before, and nobody heard the answer: a reason not to ask again leaves that open.
    const asked = dispatchUncertain(payout);
    const open = { unresolved: "payout_outcome_unknown" };
    const unknown = asked ? open : {};
    // Timed from the start of this run, or from the first asking. A clock that went backwards says nothing, so it does not
    // count as in time. The machine that asked first may be up to a second ahead of this one.
    const started = deps.now().getTime(), firstAsked = asked ? Date.parse(payout.updatedAt) : started;
    const keyKept = () => {
      const now = deps.now().getTime();
      return now >= started && now - firstAsked > -1000 && now - firstAsked < KEY_KEPT_MS;
    };
    const eligibilityRefusal = await payoutEligibilityRefusal(deps, payout);
    if (eligibilityRefusal) { results.push({ payoutId: id, result: eligibilityRefusal, ...unknown }); continue; }
    const changed = await payoutChangedSincePlan(deps, payout);
    if (changed) { results.push({ payoutId: id, result: changed, ...unknown }); continue; }
    if (asked && !keyKept()) { results.push({ payoutId: id, result: "outcome_unknown", ...open }); continue; }
    // Say it is leaving, then look again. A refund does the same the other way round, so one of the two always sees the other.
    // The marker is compared with the one read: a hold that landed first wins, and so does another worker. Asking again
    // moves the time by a millisecond only: the key is as old as the first asking, and whoever asked first can see that
    // somebody asked after them.
    const askedAt = new Date(asked ? firstAsked + 1 : started).toISOString();
    const leaving = await deps.store.transitionPayout(payout.id, ["planned"], { failureCode: NO_ANSWER, updatedAt: askedAt }, { failureCode: payout.failureCode, ...(asked && { updatedAt: payout.updatedAt }) });
    /** Whether the row still says that nobody knows: another run may have recorded the answer meanwhile. */
    const stillOpen = async () => {
      const now = await deps.store.getPayout(payout.id);
      return now.ok && now.value && !dispatchUncertain(now.value) ? {} : open;
    };
    if (!leaving.ok) { results.push({ payoutId: id, result: leaving.conflict ? "changed_concurrently" : "write_failed", ...(await stillOpen()) }); continue; }
    const since = await payoutChangedSincePlan(deps, payout);
    if (since) { results.push({ payoutId: id, result: since, ...open }); continue; }
    // A worker can pause during either database operation. Another worker can
    // already have sent the same intent since the marker became visible.
    if (!keyKept()) { results.push({ payoutId: id, result: "outcome_unknown", ...open }); continue; }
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
    // A refusal is the answer only if this was the one time it was asked. The first request may have been paid: a later one can
    // be refused for its API key or its terms, or because that payout emptied the balance and the provider no longer knows
    // the key. So after a second asking only the provider's record settles it, and its charges stay in it until then.
    if (!asked && (res.status === "declined" || (res.status === "failed" && !res.retriable && res.reason !== "idempotency_conflict"))) {
      const w = await deps.store.transitionPayout(payout.id, ["planned"], { state: "failed", failureCode: res.reason, updatedAt: nowIso }, { failureCode: NO_ANSWER, updatedAt: askedAt });
      if (!w.ok) { results.push({ payoutId: id, result: w.conflict ? "changed_concurrently" : "write_failed", ...(await stillOpen()) }); continue; }
      const released = (await deps.store.releasePayoutPayments(payout.id, nowIso)).ok;
      // A payout that failed but whose payments could not be released must be SEEN: they would otherwise never be paid.
      results.push({ payoutId: id, ...(released ? { result: `failed:${res.reason}` } : { result: `failed:${res.reason}:payments_not_released`, unresolved: "payout_not_settled" }) });
      continue;
    }
    // Turned away at the first asking: nothing was sent, so the mark comes off, unless somebody has asked since.
    if (!asked && res.status === "unavailable" && NEVER_TAKEN.has(res.reason)) {
      await deps.store.transitionPayout(payout.id, ["planned"], { failureCode: null, updatedAt: payout.updatedAt }, { failureCode: NO_ANSWER, updatedAt: askedAt });
    }
    results.push({ payoutId: id, result: `retry_later:${res.reason}`, ...(await stillOpen()) });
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
  refusal(409, "payout_outcome_unknown", "This payout may already be with the payment provider: it was sent and no answer was recorded. Nothing was held. Run it again within a day of the first try to record the provider's answer (the same request cannot pay twice), or wait for the provider's event.", { state: payout.state, failureCode: payout.failureCode });
