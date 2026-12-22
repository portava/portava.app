/**
 * What the payer of a Buddy booking is told about its payment (owner decisions, 2026-12-18).
 *
 * Cancelling a booking asks the processor to end its payment (cancelledBookingStop.ts). The processor
 * captures a confirmed payment by itself, so only its own `canceled` ends one. Until then the payer is
 * told that it may still go through, and never that it was cancelled or refunded.
 *
 * Every cancelled booking has an answer, whether or not its trip has, or had, a Trail.
 */
import { logger } from "../../../lib/logger.js";
import type { PaymentSliceDeps } from "./deps.js";
import type { BookingPaymentRecord, BookingPaymentStore } from "./model.js";
import { mayStillBeTaken } from "./openAttempts.js";

export const CANCELLED_STATUSES: readonly string[] = ["cancelled", "cancelled_by_traveler", "cancelled_by_buddy"];

/** The booking's page and its cancellation wait this long for the payment, and no longer. */
export const PAYMENT_READ_LIMIT_MS = 2000;
/** And the answer to a cancellation, which is stored by then, this long for the processor to end it. It goes on by itself. */
export const PAYMENT_STOP_LIMIT_MS = 2000;

/**
 * A booking can have several attempts, so what was taken and what may still be taken are told apart.
 *
 * none                  no payment was taken, and the processor was never given one
 * ended                 nothing was taken, and the processor has ended every attempt
 * returned              the money that was taken has all come back; nothing else is open
 * pending               no money was taken, and an attempt may still be captured
 * captured              money was taken and has not all come back; nothing else is open
 * captured_and_pending  the same, and another attempt may still be captured
 * returned_and_pending  the money that was taken has all come back, and another attempt may still be captured
 * unknown               it could not be read in time, or at all, which is not the same as having none
 */
export type BookingPaymentOutcome = "none" | "ended" | "returned" | "pending" | "captured" | "captured_and_pending" | "returned_and_pending" | "unknown";

/** `lostMinor`: what lost disputes took back from this attempt. */
export type Attempt = Pick<BookingPaymentRecord, "state" | "intentRef" | "intentState" | "amountCapturedMinor" | "amountRefundedMinor" | "providerCancelOwed"> & { readonly lostMinor?: number };

/** A lost dispute takes money back by another way than a refund, and not always all of it. */
export const keptMoney = (p: Attempt) => p.amountCapturedMinor > p.amountRefundedMinor + (p.lostMinor ?? 0);

export function paymentOutcome(attempts: readonly Attempt[]): Exclude<BookingPaymentOutcome, "unknown"> {
  const open = attempts.some(mayStillBeTaken), taken = attempts.some((p) => p.amountCapturedMinor > 0);
  if (attempts.some(keptMoney)) return open ? "captured_and_pending" : "captured";
  if (open) return taken ? "returned_and_pending" : "pending";
  return taken ? "returned" : attempts.some((p) => p.intentRef !== null) ? "ended" : "none";
}

/** What lost disputes took back from an attempt, or null when that is not recorded. */
export function lostMinor(disputes: unknown): number | null {
  const lost = Object.values((disputes ?? {}) as Record<string, { accepted?: { state: string; amountMinor: number } | null }>).flatMap((d) => d.accepted?.state === "lost" ? [d.accepted.amountMinor] : []);
  return lost.length ? lost.reduce((sum, n) => sum + n, 0) : null;
}

const unread = (bookingId: string, err: unknown) => { logger.warn({ err, bookingId }, "payment of a booking could not be read"); return "unknown" as const; };

/** The outcome of a booking's attempts, or of those that `covers` names. Never throws: what cannot be read is `unknown`. */
export async function readPaymentOutcome(
  store: Pick<BookingPaymentStore, "listPaymentsForBooking" | "readDisputeEvidence">, bookingId: string, covers: (p: BookingPaymentRecord) => boolean = () => true,
): Promise<BookingPaymentOutcome> {
  try {
    const payments = await store.listPaymentsForBooking(bookingId);
    if (!payments.ok) return unread(bookingId, payments.detail);
    const attempts: Attempt[] = [];
    for (const p of payments.value.filter(covers)) {
      if (p.state !== "reversed") { attempts.push(p); continue; }
      const held = await store.readDisputeEvidence(p.id);
      if (!held.ok) return unread(bookingId, held.detail);
      const lost = lostMinor(held.value);
      if (lost === null) return unread(bookingId, "a lost dispute without its amount");
      attempts.push({ ...p, lostMinor: lost });
    }
    return paymentOutcome(attempts);
  } catch (err) { return unread(bookingId, err); }
}

/**
 * The booking's attempts as this file needs them, in a read of its own: the payment store also reaches the payouts, and
 * the booking's page has nothing to do with those. `*`, because a database without `disputes` can still answer for every
 * payment but a lost one.
 */
async function attemptsOf(sc: any, bookingId: string, stop: AbortSignal): Promise<BookingPaymentOutcome> {
  const { data, error } = await sc.from("rent_buddy_booking_payments").select("*").eq("booking_id", bookingId).abortSignal(stop);
  if (error || !Array.isArray(data)) return unread(bookingId, error ?? "no rows");
  const attempts: Attempt[] = [];
  for (const r of data) {
    const lost = r.state === "reversed" ? lostMinor(r.disputes) : 0, captured = Number(r.amount_captured_minor), refunded = Number(r.amount_refunded_minor);
    if (lost === null) return unread(bookingId, "a lost dispute without its amount");
    if (!Number.isSafeInteger(captured) || !Number.isSafeInteger(refunded)) return unread(bookingId, "an attempt without its amounts");
    attempts.push({ state: r.state, intentRef: r.intent_ref, intentState: r.intent_state, providerCancelOwed: r.provider_cancel_owed !== false,
      amountCapturedMinor: captured, amountRefundedMinor: refunded, lostMinor: lost });
  }
  return paymentOutcome(attempts);
}

/** For the payer only, and null until the booking is cancelled. Never waits long: the cancellation stands whatever this finds. */
export async function cancelledBookingPayment(sc: any, booking: { id: string; status: string }): Promise<BookingPaymentOutcome | null> {
  const { id, status } = booking;
  if (!CANCELLED_STATUSES.includes(status)) return null;
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"unknown">((r) => { timer = setTimeout(() => { r(unread(id, "no answer in time")); stop.abort(); }, PAYMENT_READ_LIMIT_MS); });
  try { return await Promise.race([attemptsOf(sc, id, stop.signal), late]); }
  catch (err) { return unread(id, err); }
  finally { clearTimeout(timer); }
}

let testDeps: ((sc: any) => PaymentSliceDeps) | null = null;
/** Tests only: the processor and the store that the functions below use. */
export const _setTestStopDeps = (make: typeof testDeps): void => { testDeps = make; };
const depsFor = async (sc: any): Promise<PaymentSliceDeps> => (testDeps ?? (await import("../../../routes/rentABuddyPayments.js")).productionPaymentDeps)(sc);

/**
 * For the payer of a booking that its Buddy cancelled, while money of it is still here: does it go back by itself, or does
 * support look at it first (refundRequests.ts, moneyBack)? Undefined when that cannot be said. The payment code is loaded
 * only then, and the booking's page does not wait longer than PAYMENT_READ_LIMIT_MS for it.
 */
export async function cancelledBookingMoneyBack(sc: any, booking: { id: string; status: string }, payment: BookingPaymentOutcome | null): Promise<"by_itself" | "support" | undefined> {
  if (booking.status !== "cancelled_by_buddy" || (payment !== "captured" && payment !== "captured_and_pending")) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), PAYMENT_READ_LIMIT_MS); });
  const work = (async () => {
    const { moneyBack, supabaseRefundRequestStore } = await import("./refundRequests.js"), deps = await depsFor(sc), b = await deps.store.loadBooking(booking.id);
    if (!b.ok || !b.value) return undefined;
    const rows = await supabaseRefundRequestStore(sc).list(b.value.bookingId, b.value.travelerId);
    return rows.ok ? await moneyBack(deps, b.value, rows.value, payment) ?? undefined : undefined;
  })().catch((err) => { unread(booking.id, err); return undefined; });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

/**
 * Ask the processor now to end what is open for these bookings, or for those of a service plan, as far as they are
 * cancelled, and for the money that goes back by itself. The cancellation is stored already and stands: this never throws
 * and does not wait longer than PAYMENT_STOP_LIMIT_MS, and the sweep asks again for what is left. The payment code is loaded
 * only here, because the booking's page has nothing to do with it.
 */
export async function stopPaymentsOf(sc: any, which: readonly string[] | { readonly planId: string }): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((r) => { timer = setTimeout(r, PAYMENT_STOP_LIMIT_MS); });
  const work = (async () => {
    const { bookingsOfPlan, stopCancelledBooking } = await import("./cancelledBookingStop.js"), { handToSupport, supabaseRefundRequestStore } = await import("./refundRequests.js");
    const deps = await depsFor(sc);
    for (const id of "planId" in which ? await bookingsOfPlan(sc, which.planId) : which) {
      const found = await stopCancelledBooking(deps, id);
      if (found) await handToSupport(deps, supabaseRefundRequestStore(sc), found);
    }
  })().catch((err) => { logger.warn({ err, which }, "the payment of a cancelled booking awaits the next sweep"); });
  await Promise.race([work, late]);
  clearTimeout(timer);
}
