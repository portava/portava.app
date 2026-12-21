/**
 * Cancelling a Buddy booking ends its payment too (owner decision, 2026-12-18).
 *
 *   Whoever cancels (the traveller, the Buddy, support or the system), the payment provider is asked to end every payment
 *   that is still open. The cancellation stands whatever the provider answers. It is asked again until it confirms, and
 *   until then the payer reads "pending". Money that is taken all the same goes to the normal refund rules.
 *
 * The order to stop is the cancelled booking itself with a payment that can still be taken: both are stored before
 * anybody is asked, in the same write that cancels the booking. So no way of cancelling can forget it, also not one in SQL,
 * and an interruption loses nothing. The routes ask at once; the sweep finds what is left.
 *
 * `openAttempts.ts` does the ending, as it does for a refund request and for a refund.
 */
import { randomUUID } from "node:crypto";

import { logger } from "../../../lib/logger.js";
import type { CancelReason } from "../PaymentProvider.js";
import { CANCELLED_STATUSES } from "./cancelledBookingPayment.js";
import type { PaymentSliceDeps, SliceOutcome } from "./deps.js";
import type { FirstCapture } from "./ledgerPostings.js";
import type { BookingForPayment, BookingPaymentRecord, Read, RefundRecord } from "./model.js";
import { endBookingAttempts, mayStillBeTaken } from "./openAttempts.js";
import { requestBookingRefund, type RefundTrigger } from "./refunds.js";

export const isCancelled = (b: Pick<BookingForPayment, "status">): boolean => CANCELLED_STATUSES.includes(b.status);
/** The booking is over, and it was over before its start: the time of the cancellation is the server's own record. */
export const cancelledInTime = (b: BookingForPayment): boolean => isCancelled(b) && !!b.cancelledAt && !!b.startsAt && Date.parse(b.cancelledAt) < Date.parse(b.startsAt);

const REASON: Readonly<Record<string, CancelReason>> = { cancelled_by_traveler: "requested_by_payer", cancelled_by_buddy: "requested_by_recipient" };

/**
 * Which of the owner's refund rules a cancelled booking falls under. The Buddy's cancellation after the start is a full
 * refund without a person first. Null is for support: without its start nobody can say whether the booking had begun (owner,
 * 2026-12-19), and the same goes for the time of the cancellation, unless the start is still to come.
 */
export function refundRule(b: BookingForPayment, now: Date): RefundTrigger | null {
  const start = Date.parse(b.startsAt ?? ""), over = Date.parse(b.cancelledAt ?? "");
  if (!Number.isFinite(start) || (!Number.isFinite(over) && now.getTime() >= start)) return null;
  return b.status === "cancelled_by_buddy" && over >= start ? "provider_cancelled" : "cancelled_before_service";
}
const BY_THE_RULES: readonly string[] = ["cancelled_before_service", "provider_cancelled"];
/** Is it the refund of a cancelled booking that the rules give, and not one that support decided? */
export const isByTheRules = (r: Pick<RefundRecord, "reason">): boolean => BY_THE_RULES.includes(r.reason);

/**
 * Ask the refund process for a cancelled booking's money, by its rules, in the name of who asks: the traveller, or the
 * system, which acts for Portava as it does for a late booking that was closed. Asking again is the same refund, whoever
 * asks, so it keeps the name of the first.
 *
 *   "failed_before"  the provider gave up on it, and every request would send it again as a new one. Once is for the
 *                    traveller to ask. The system does not ask after any refund of the payment failed: a person decides.
 *   "for_support"    no rule can say what is due
 */
export async function refundByTheRules(deps: PaymentSliceDeps, b: BookingForPayment, by: "traveller" | "system"): Promise<SliceOutcome | "failed_before" | "for_support"> {
  for (let look = 1; ; look++) {
    const payments = await deps.store.listPaymentsForBooking(b.bookingId);
    if (!payments.ok) throw new Error(payments.detail);
    let first: RefundRecord | undefined;
    for (const p of payments.value.filter((x) => x.amountCapturedMinor > x.amountRefundedMinor)) {
      const rows = await deps.store.listRefundsForPayment(p.id);
      if (!rows.ok) throw new Error(rows.detail);
      const own = rows.value.filter(isByTheRules), over = (x: RefundRecord) => x.state === "failed" || x.state === "canceled";
      if (by === "system" ? rows.value.some(over) : own.length > 0 && own.every(over)) return "failed_before";
      first ??= own[0];
    }
    const trigger = (first?.reason as RefundTrigger | undefined) ?? refundRule(b, deps.now());
    if (!trigger) return "for_support";
    const role = first?.requestedByRole ?? (by === "system" ? "admin" : "traveler");
    const asked = await requestBookingRefund(deps, {
      bookingId: b.bookingId, trigger, actorIsAdmin: role === "admin", actorUserId: role === "buddy" && b.buddyUserId ? b.buddyUserId : b.travelerId,
      ...(by === "system" ? { worker: true as const } : {}),
    });
    // Somebody else asked for it at the same moment, in another name. It is the same refund, so it is asked for in theirs.
    if (asked.body["error"] !== "refund_terms_changed" || first || look === 2) return asked;
  }
}

/** Every attempt ended and nothing was taken: the booking does not wait for a payment any more. */
export async function nothingIsTaken(deps: PaymentSliceDeps, bookingId: string, payments: readonly BookingPaymentRecord[]): Promise<void> {
  if (payments.every((p) => p.amountCapturedMinor === 0 && !mayStillBeTaken(p))) await deps.store.setBookingPaymentStatus(bookingId, "failed", "pending");
}

/** Two clocks, and the provider's counts in whole seconds. */
const CLOCKS_DIFFER_MS = 5_000;
/**
 * Does this money go back without a request? Only what was taken although the booking was cancelled: by the provider's time,
 * and recorded since. What was paid before goes back when the traveller asks, however late we heard of it. Whether it should
 * go back by itself too when the Buddy cancels is a question for the owner (2026-12-19), and this is the one place to change.
 */
const goesBackByItself = (b: Pick<BookingForPayment, "cancelledAt">, taken: FirstCapture): boolean => {
  const over = Date.parse(b.cancelledAt ?? "");
  return Date.parse(taken.bookedAt) >= over && Date.parse(taken.takenAt) >= over - CLOCKS_DIFFER_MS;
};

/**
 * End what is still open for one cancelled booking, and ask for what was taken although it was cancelled. Safe to repeat and
 * to run twice at once. Throws when something cannot be read. Returns the booking when only support can say what is due.
 */
export async function stopCancelledBooking(deps: PaymentSliceDeps, bookingId: string): Promise<BookingForPayment | null> {
  const read = async () => { const r = await deps.store.listPaymentsForBooking(bookingId); if (!r.ok) throw new Error(r.detail); return r.value; };
  const before = await read();
  if (before.length === 0) return null;
  const found = await deps.store.loadBooking(bookingId);
  if (!found.ok) throw new Error(found.detail);
  const b = found.value;
  if (!b || !isCancelled(b)) return null;
  let after = before;
  if (before.some(mayStillBeTaken)) {
    await endBookingAttempts(deps, bookingId, REASON[b.status] ?? "service_unavailable", before);
    after = await read();
    await nothingIsTaken(deps, bookingId, after);
  }
  // A part or all of it went back, or a dispute decides it, when it is not `succeeded`.
  for (const p of after.filter((x) => x.state === "succeeded")) {
    // Nobody can say whether it was paid before. Support decides, unless the start is still to come: then all of it is due
    // when the traveller asks.
    if (!Number.isFinite(Date.parse(b.cancelledAt ?? ""))) return refundRule(b, deps.now()) ? null : b;
    const taken = (await deps.ledger.firstCapture?.(p)) ?? { ok: false as const };
    if (!taken.ok) throw new Error("when this payment was taken could not be read");
    // What its rules refuse, and what failed before, stays in the owner's report as cancelled_booking_paid, and the
    // traveller is offered to ask for it.
    if (taken.value && goesBackByItself(b, taken.value)) return (await refundByTheRules(deps, b, "system")) === "for_support" ? b : null;
  }
  return null;
}

/** The bookings of a service plan. It can only be discarded where this table exists. */
export async function bookingsOfPlan(sc: any, planId: string): Promise<string[]> {
  const { data, error } = await sc.from("rab_service_members").select("booking_id").eq("plan_id", planId);
  if (error) throw error;
  return (data ?? []).map((m: { booking_id: string }) => m.booking_id);
}

/** Payments of cancelled bookings that may have something left to do, by their id. */
export interface CancelledPaymentsPage {
  readonly rows: readonly { readonly paymentId: string; readonly bookingId: string; readonly due: boolean }[];
  readonly last: boolean;
}
export type CancelledPayments = (after: string | null) => Promise<Read<CancelledPaymentsPage>>;

const PAGE = 200, BOOKINGS_A_SWEEP = 50, SWEEP_FOR_MS = 120_000, TAKEN_WITHIN_MS = 30 * 24 * 3_600_000;

/**
 * Where the last sweep stopped, so that those which do not end never stand in front of the others. After a restart it starts
 * at any place: a server that restarts often would otherwise ask for the same ones each time.
 */
let stoppedAt: string | null = randomUUID();

/**
 * Ask again for every cancelled booking with something left to do, and for those that were cancelled without asking. Returns
 * how many. `toSupport` gets those whose money only support can decide about.
 */
export async function stopCancelledPayments(
  deps: PaymentSliceDeps, payments: CancelledPayments, toSupport: (b: BookingForPayment) => Promise<void>, until = Date.now() + SWEEP_FOR_MS,
): Promise<number> {
  const done = new Set<string>();
  let wrapped = stoppedAt === null;
  for (;;) {
    const page = await payments(stoppedAt);
    if (!page.ok) { logger.warn({ detail: page.detail }, "payments of cancelled bookings could not be read"); return done.size; }
    for (const r of page.value.rows) {
      if (r.due && !done.has(r.bookingId)) {
        if (done.size >= BOOKINGS_A_SWEEP || Date.now() >= until) return done.size;
        done.add(r.bookingId);
        try { const b = await stopCancelledBooking(deps, r.bookingId); if (b) await toSupport(b); }
        catch (err) { logger.warn({ err, bookingId: r.bookingId }, "the payment of a cancelled booking awaits the next try"); }
      }
      stoppedAt = r.paymentId;
    }
    if (!page.value.last) continue;
    stoppedAt = null;
    if (wrapped) return done.size;
    wrapped = true;
  }
}

/** Over the service client. */
export function supabaseCancelledPayments(sc: any, now: () => Date = () => new Date()): CancelledPayments {
  return async (after) => {
    try {
      const since = new Date(now().getTime() - TAKEN_WITHIN_MS).toISOString();
      let q = sc.from("rent_buddy_booking_payments")
        .select("id, booking_id, state, intent_ref, intent_state, provider_cancel_owed, amount_captured_minor, updated_at, rent_buddy_bookings!inner(status, cancelled_at)")
        .in("rent_buddy_bookings.status", [...CANCELLED_STATUSES])
        .or(`and(amount_captured_minor.eq.0,or(provider_cancel_owed.is.true,and(state.neq.canceled,or(intent_state.is.null,intent_state.neq.canceled)))),and(state.eq.succeeded,updated_at.gte."${since}")`);
      if (after !== null) q = q.gt("id", after);
      const { data, error } = await q.order("id", { ascending: true }).limit(PAGE);
      if (error || !Array.isArray(data)) return { ok: false, detail: "cancelled bookings' payments read failed" };
      return { ok: true, value: { last: data.length < PAGE, rows: data.map((r: any) => ({
        paymentId: r.id, bookingId: r.booking_id,
        due: mayStillBeTaken({ state: r.state, intentRef: r.intent_ref, intentState: r.intent_state, amountCapturedMinor: Number(r.amount_captured_minor), providerCancelOwed: r.provider_cancel_owed })
          // Written since the cancellation, as every capture after it is, or the time of the cancellation is missing.
          || (r.state === "succeeded" && !(Date.parse(r.updated_at) < Date.parse(r.rent_buddy_bookings.cancelled_at ?? ""))),
      })) } };
    } catch { return { ok: false, detail: "cancelled bookings' payments read threw" }; }
  };
}
