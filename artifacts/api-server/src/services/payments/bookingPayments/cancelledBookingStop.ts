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
import { logger } from "../../../lib/logger.js";
import type { CancelReason } from "../PaymentProvider.js";
import { CANCELLED_STATUSES } from "./cancelledBookingPayment.js";
import { stampAfter, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import type { BookingForPayment, BookingPaymentRecord, Read } from "./model.js";
import { endBookingAttempts, mayStillBeTaken } from "./openAttempts.js";
import { requestBookingRefund, type RefundTrigger } from "./refunds.js";

export const isCancelled = (b: Pick<BookingForPayment, "status">): boolean => CANCELLED_STATUSES.includes(b.status);
/** The booking is over, and it was over before its start: the time of the cancellation is the server's own record. */
export const cancelledInTime = (b: BookingForPayment): boolean => isCancelled(b) && !!b.cancelledAt && !!b.startsAt && Date.parse(b.cancelledAt) < Date.parse(b.startsAt);

const REASON: Readonly<Record<string, CancelReason>> = { cancelled_by_traveler: "requested_by_payer", cancelled_by_buddy: "requested_by_recipient" };

/**
 * On an attempt that did not end when it was asked to. The webhook that books a capture keeps it, so it tells later that
 * the money was taken although the booking was cancelled.
 */
export const STOP_ORDERED = "booking_cancelled";

/** Which of the owner's refund rules a cancelled booking falls under, and whose cancellation it was. */
function rule(b: BookingForPayment): { readonly trigger: RefundTrigger; readonly actorUserId: string } {
  return b.status === "cancelled_by_buddy" && !cancelledInTime(b) && b.buddyUserId
    ? { trigger: "provider_cancelled", actorUserId: b.buddyUserId }
    : { trigger: "cancelled_before_service", actorUserId: b.travelerId };
}
/** The reason on a refund that was asked for by the rules, and not by support. */
export const refundReason = (b: BookingForPayment): RefundTrigger => rule(b).trigger;

/**
 * A refund that the provider gave up on would be sent again as a new one by every request. Once is for the traveller
 * to ask; whether it goes out again is for a person to say.
 */
async function failedBefore(deps: PaymentSliceDeps, b: BookingForPayment, payments: readonly BookingPaymentRecord[]): Promise<boolean> {
  for (const p of payments.filter((x) => x.amountCapturedMinor > x.amountRefundedMinor)) {
    const rows = await deps.store.listRefundsForPayment(p.id);
    if (!rows.ok) continue; // the refund process reads them again, and refuses when it cannot
    const own = rows.value.filter((x) => x.reason === refundReason(b));
    if (own.length > 0 && own.every((x) => x.state === "failed" || x.state === "canceled")) return true;
  }
  return false;
}

/** Ask the refund process for a cancelled booking's money, by its rules. Asking again is the same refund. */
export async function refundByTheRules(deps: PaymentSliceDeps, b: BookingForPayment, payments: readonly BookingPaymentRecord[]): Promise<SliceOutcome | "failed_before"> {
  if (await failedBefore(deps, b, payments)) return "failed_before";
  return requestBookingRefund(deps, { bookingId: b.bookingId, actorIsAdmin: false, ...rule(b) });
}

/** Every attempt ended and nothing was taken: the booking does not wait for a payment any more. */
export async function nothingIsTaken(deps: PaymentSliceDeps, bookingId: string, payments: readonly BookingPaymentRecord[]): Promise<void> {
  if (payments.every((p) => p.amountCapturedMinor === 0 && !mayStillBeTaken(p))) await deps.store.setBookingPaymentStatus(bookingId, "failed", "pending");
}

/** Two clocks, and the provider's counts in seconds. */
const CLOCKS_DIFFER_MS = 60_000;
/**
 * Taken although the booking was cancelled: it was asked to stop, or it is on record only since the cancellation, and the
 * provider's own time of it is not older either. A payment from before it is refunded when the traveller asks, as ever.
 */
const takenAfter = (b: Pick<BookingForPayment, "cancelledAt">, p: Pick<BookingPaymentRecord, "state" | "failureReason" | "updatedAt"> & { readonly providerAt: string | null }): boolean => {
  if (p.state !== "succeeded") return false; // a part or all of it went back, or a dispute decides it
  const over = Date.parse(b.cancelledAt ?? "");
  return p.failureReason === STOP_ORDERED || (Date.parse(p.updatedAt) >= over && Date.parse(p.providerAt ?? "") >= over - CLOCKS_DIFFER_MS);
};

/** End what is still open for one cancelled booking. Safe to repeat and to run twice at once. Throws when it cannot be read. */
export async function stopCancelledBooking(deps: PaymentSliceDeps, bookingId: string): Promise<void> {
  const read = async () => { const r = await deps.store.listPaymentsForBooking(bookingId); if (!r.ok) throw new Error(r.detail); return r.value; };
  const before = await read();
  if (before.length === 0) return;
  const found = await deps.store.loadBooking(bookingId);
  if (!found.ok) throw new Error(found.detail);
  const b = found.value;
  if (!b || !isCancelled(b)) return;
  const open = before.filter(mayStillBeTaken);
  if (open.length > 0) await endBookingAttempts(deps, bookingId, REASON[b.status] ?? "service_unavailable", before);
  const after = open.length > 0 ? await read() : before;
  for (const p of after.filter((x) => mayStillBeTaken(x) && x.failureReason !== STOP_ORDERED)) {
    // Somebody who wrote it meanwhile, such as a webhook with the capture, is seen below or by the next sweep.
    await deps.store.updatePaymentIfUnchanged(p.id, p, { failureReason: STOP_ORDERED, updatedAt: stampAfter(p.updatedAt, deps.now()) });
  }
  if (open.length > 0) await nothingIsTaken(deps, bookingId, after);
  const wasOpen = new Set(open.map((p) => p.id));
  if (after.some((p) => takenAfter(b, { ...p, providerAt: p.lastSnapshot?.updatedAt ?? null, ...(wasOpen.has(p.id) ? { failureReason: STOP_ORDERED } : {}) }))) {
    // What its rules refuse, and what failed before, stays in the owner's report as cancelled_booking_paid, and the
    // traveller is offered to ask for it.
    await refundByTheRules(deps, b, after);
  }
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

/** Where the last sweep stopped, so that those which do not end never stand in front of the others. */
let stoppedAt: string | null = null;

/** Ask again for every cancelled booking with something left to do, and for those that were cancelled without asking. Returns how many. */
export async function stopCancelledPayments(deps: PaymentSliceDeps, payments: CancelledPayments, until = Date.now() + SWEEP_FOR_MS): Promise<number> {
  const done = new Set<string>();
  let wrapped = stoppedAt === null;
  for (;;) {
    const page = await payments(stoppedAt);
    if (!page.ok) { logger.warn({ detail: page.detail }, "payments of cancelled bookings could not be read"); return done.size; }
    for (const r of page.value.rows) {
      if (r.due && !done.has(r.bookingId)) {
        if (done.size >= BOOKINGS_A_SWEEP || Date.now() >= until) return done.size;
        done.add(r.bookingId);
        try { await stopCancelledBooking(deps, r.bookingId); }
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
        .select("id, booking_id, state, intent_ref, intent_state, provider_cancel_owed, failure_reason, amount_captured_minor, updated_at, provider_at:last_snapshot->>updatedAt, rent_buddy_bookings!inner(status, cancelled_at)")
        .in("rent_buddy_bookings.status", [...CANCELLED_STATUSES])
        .or(`and(amount_captured_minor.eq.0,or(provider_cancel_owed.is.true,and(state.neq.canceled,or(intent_state.is.null,intent_state.neq.canceled)))),and(state.eq.succeeded,updated_at.gte."${since}")`);
      if (after !== null) q = q.gt("id", after);
      const { data, error } = await q.order("id", { ascending: true }).limit(PAGE);
      if (error || !Array.isArray(data)) return { ok: false, detail: "cancelled bookings' payments read failed" };
      return { ok: true, value: { last: data.length < PAGE, rows: data.map((r: any) => ({
        paymentId: r.id, bookingId: r.booking_id,
        due: mayStillBeTaken({ state: r.state, intentRef: r.intent_ref, intentState: r.intent_state, amountCapturedMinor: Number(r.amount_captured_minor), providerCancelOwed: r.provider_cancel_owed })
          || takenAfter({ cancelledAt: r.rent_buddy_bookings.cancelled_at }, { state: r.state, failureReason: r.failure_reason, updatedAt: r.updated_at, providerAt: r.provider_at }),
      })) } };
    } catch { return { ok: false, detail: "cancelled bookings' payments read threw" }; }
  };
}
