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

/**
 * pending   an attempt may still be captured
 * captured  money was taken and has not all come back
 * unknown   the payments could not be read, which is not the same as having none
 */
export type CancelledBookingPayment = "pending" | "captured" | "unknown";

type Attempt = Pick<BookingPaymentRecord, "state" | "intentRef" | "intentState" | "amountCapturedMinor" | "amountRefundedMinor">;

/** A failed attempt counts too: its intent can be confirmed again for as long as the processor keeps it open. */
const mayStillBeTaken = (p: Attempt) =>
  p.amountCapturedMinor === 0 && p.state !== "canceled" && p.intentState !== "canceled" && (p.intentRef !== null || p.state === "creating");
/** A lost dispute (`reversed`) took the money back by another way than a refund. */
const keptMoney = (p: Attempt) => p.state !== "reversed" && p.amountCapturedMinor > p.amountRefundedMinor;

export function paymentOutcome(attempts: readonly Attempt[]): Exclude<CancelledBookingPayment, "unknown"> | null {
  return attempts.some(mayStillBeTaken) ? "pending" : attempts.some(keptMoney) ? "captured" : null;
}

/** For the payer only. Never throws: the cancellation stands whatever this finds. */
export async function cancelledBookingPayment(sc: any, booking: { id: string; trip_id: string | null; status: string }): Promise<CancelledBookingPayment | null> {
  if (!booking.trip_id || !CANCELLED.includes(booking.status)) return null;
  const unread = (err: unknown) => { logger.warn({ err, bookingId: booking.id }, "payment of a cancelled booking could not be read"); return "unknown" as const; };
  try {
    const trail = await sc.from("trail_itinerary_requests").select("id").eq("trip", booking.trip_id).limit(1);
    if (trail.error) return isTableAbsentError(trail.error) ? null : unread(trail.error);
    if (!trail.data?.length) return null;
    const attempts = await supabaseBookingPaymentStore(sc).listPaymentsForBooking(booking.id);
    return attempts.ok ? paymentOutcome(attempts.value) : unread(attempts.detail);
  } catch (err) { return unread(err); }
}
