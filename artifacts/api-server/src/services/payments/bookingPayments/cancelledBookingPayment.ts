/**
 * What the payer of a Buddy booking is told about its payment (owner decisions, 2026-12-18).
 *
 * Cancelling a booking does not cancel its payment. The processor captures a confirmed payment by
 * itself, so only its own `canceled` ends one. Until then the payer is told that it may still go
 * through, and never that it was cancelled or refunded.
 *
 * Every cancelled booking has an answer, whether or not its trip has, or had, a Trail.
 */
import { logger } from "../../../lib/logger.js";
import type { BookingPaymentRecord, BookingPaymentStore } from "./model.js";
import { mayStillBeTaken } from "./openAttempts.js";
import { supabaseBookingPaymentStore } from "./supabaseStore.js";

export const CANCELLED_STATUSES: readonly string[] = ["cancelled", "cancelled_by_traveler", "cancelled_by_buddy"];

/** The booking's page and its cancellation wait this long for the payment, and no longer. */
export const PAYMENT_READ_LIMIT_MS = 2000;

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
const keptMoney = (p: Attempt) => p.amountCapturedMinor > p.amountRefundedMinor + (p.lostMinor ?? 0);

export function paymentOutcome(attempts: readonly Attempt[]): Exclude<BookingPaymentOutcome, "unknown"> {
  const open = attempts.some(mayStillBeTaken), taken = attempts.some((p) => p.amountCapturedMinor > 0);
  if (attempts.some(keptMoney)) return open ? "captured_and_pending" : "captured";
  if (open) return taken ? "returned_and_pending" : "pending";
  return taken ? "returned" : attempts.some((p) => p.intentRef !== null) ? "ended" : "none";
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
      const lost = Object.values(held.value).flatMap((d) => d.accepted?.state === "lost" ? [d.accepted.amountMinor] : []);
      if (!lost.length) return unread(bookingId, "a lost dispute without its amount");
      attempts.push({ ...p, lostMinor: lost.reduce((sum, n) => sum + n, 0) });
    }
    return paymentOutcome(attempts);
  } catch (err) { return unread(bookingId, err); }
}

/** For the payer only, and null until the booking is cancelled. Never waits long: the cancellation stands whatever this finds. */
export async function cancelledBookingPayment(sc: any, booking: { id: string; status: string }): Promise<BookingPaymentOutcome | null> {
  const { id, status } = booking;
  if (!CANCELLED_STATUSES.includes(status)) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"unknown">((r) => { timer = setTimeout(() => r(unread(id, "no answer in time")), PAYMENT_READ_LIMIT_MS); });
  try { return await Promise.race([readPaymentOutcome(supabaseBookingPaymentStore(sc), id), late]); } finally { clearTimeout(timer); }
}
