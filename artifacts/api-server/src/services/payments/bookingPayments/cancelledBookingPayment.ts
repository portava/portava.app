/**
 * What the payer of a cancelled Buddy booking is told about its payment (owner decision, 2026-12-18).
 *
 * Cancelling a booking does not cancel its payment. The processor captures a confirmed payment by
 * itself, so only its own `canceled` ends one. Until then the payer is told that it may still go
 * through, and never that it was cancelled or refunded.
 *
 * Scope: bookings on a trip that has a Trail. Any other booking gets null, as before.
 */
import { logger } from "../../../lib/logger.js";
import { isTableAbsentError } from "../../../lib/tableAbsence.js";
import type { BookingPaymentRecord } from "./model.js";
import { supabaseBookingPaymentStore } from "./supabaseStore.js";

const CANCELLED = ["cancelled", "cancelled_by_traveler", "cancelled_by_buddy"];

/** The booking's page and its cancellation wait this long for the payment, and no longer. */
export const PAYMENT_READ_LIMIT_MS = 2000;

/**
 * A booking can have several attempts, so what was taken and what may still be taken are told apart.
 *
 * pending               no money was taken, and an attempt may still be captured
 * captured              money was taken and has not all come back; nothing else is open
 * captured_and_pending  the same, and another attempt may still be captured
 * returned_and_pending  the money that was taken has all come back, and another attempt may still be captured
 * unknown               it could not be read in time, or at all, which is not the same as having none
 */
export type CancelledBookingPayment = "pending" | "captured" | "captured_and_pending" | "returned_and_pending" | "unknown";

/** `lostMinor`: what lost disputes took back from this attempt. */
type Attempt = Pick<BookingPaymentRecord, "state" | "intentRef" | "intentState" | "amountCapturedMinor" | "amountRefundedMinor"> & { readonly lostMinor?: number };

/** A failed attempt counts too: its intent can be confirmed again for as long as the processor keeps it open. */
const mayStillBeTaken = (p: Attempt) =>
  p.amountCapturedMinor === 0 && p.state !== "canceled" && p.intentState !== "canceled" && (p.intentRef !== null || p.state === "creating");
/** A lost dispute takes money back by another way than a refund, and not always all of it. */
const keptMoney = (p: Attempt) => p.amountCapturedMinor > p.amountRefundedMinor + (p.lostMinor ?? 0);

export function paymentOutcome(attempts: readonly Attempt[]): Exclude<CancelledBookingPayment, "unknown"> | null {
  const open = attempts.some(mayStillBeTaken);
  if (attempts.some(keptMoney)) return open ? "captured_and_pending" : "captured";
  if (!open) return null;
  return attempts.some((p) => p.amountCapturedMinor > 0) ? "returned_and_pending" : "pending";
}

const unread = (bookingId: string, err: unknown) => { logger.warn({ err, bookingId }, "payment of a cancelled booking could not be read"); return "unknown" as const; };

async function read(sc: any, booking: { id: string; trip_id: string }): Promise<CancelledBookingPayment | null> {
  try {
    const trail = await sc.from("trail_itinerary_requests").select("id").eq("trip", booking.trip_id).limit(1);
    if (trail.error) return isTableAbsentError(trail.error) ? null : unread(booking.id, trail.error);
    if (!trail.data?.length) return null;
    const store = supabaseBookingPaymentStore(sc), payments = await store.listPaymentsForBooking(booking.id);
    if (!payments.ok) return unread(booking.id, payments.detail);
    const attempts: Attempt[] = [];
    for (const p of payments.value) {
      if (p.state !== "reversed") { attempts.push(p); continue; }
      const held = await store.readDisputeEvidence(p.id);
      if (!held.ok) return unread(booking.id, held.detail);
      const lost = Object.values(held.value).flatMap((d) => d.accepted?.state === "lost" ? [d.accepted.amountMinor] : []);
      if (!lost.length) return unread(booking.id, "a lost dispute without its amount");
      attempts.push({ ...p, lostMinor: lost.reduce((sum, n) => sum + n, 0) });
    }
    return paymentOutcome(attempts);
  } catch (err) { return unread(booking.id, err); }
}

/** For the payer only. Never throws and never waits long: the cancellation stands whatever this finds. */
export async function cancelledBookingPayment(sc: any, booking: { id: string; trip_id: string | null; status: string }): Promise<CancelledBookingPayment | null> {
  const { id, trip_id, status } = booking;
  if (!trip_id || !CANCELLED.includes(status)) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"unknown">((r) => { timer = setTimeout(() => r(unread(id, "no answer in time")), PAYMENT_READ_LIMIT_MS); });
  try { return await Promise.race([read(sc, { id, trip_id }), late]); } finally { clearTimeout(timer); }
}
