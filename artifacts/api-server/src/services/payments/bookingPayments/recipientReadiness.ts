/**
 * recipientReadiness: whether a buddy's payment-provider verification lets
 * them offer, or be booked for, a Rent-a-Buddy service right now.
 *
 * ── THE OWNER'S RULING (OD-PAY-10, 2026-10-04) ──────────────────────────────
 *   "No unverified bookings. Require identity and payment-provider verification
 *    before someone can offer or book the service."
 * Identity is decided per person by lib/rentBuddyIdentityEligibility.ts. This
 * module decides the PAYMENT-PROVIDER half for the buddy, from the buddy's
 * stored recipient row (migration 3931 `rent_buddy_payment_recipients`, which
 * the provider's onboarding webhooks keep current):
 *
 *   ready        a recipient row exists for the buddy's payment party, with
 *                verified onboarding, charges and payouts enabled, and active
 *                transfer and card-payment capabilities for our direct charge.
 *   not_ready    a required observation is absent, pending, or restricted
 *   unreadable   the payment state could not be checked
 *
 * Search and publishing use the stored evidence. Booking independently reads
 * the processor before creating a booking. Checkout checks again before payment.
 */
import type { BookingPaymentStore, Read } from "./model.js";
import { storedRecipientRefusal, type StoredRecipientProof } from "./recipientProof.js";
import { supabaseBookingPaymentStore } from "./supabaseStore.js";

export type BuddyPaymentReadiness =
  | { readonly state: "ready" }
  | { readonly state: "not_ready"; readonly why: "no_party" | "no_recipient" | NonNullable<ReturnType<typeof storedRecipientRefusal>> }
  | { readonly state: "unreadable" };

/** Decide from the two stored reads. Never throws. */
export async function readBuddyPaymentReadiness(
  store: Pick<BookingPaymentStore, "partyForProfile"> & { getRecipient(partyId: string): Promise<Read<StoredRecipientProof | null>> },
  buddyUserId: string,
): Promise<BuddyPaymentReadiness> {
  try {
    const party = await store.partyForProfile(buddyUserId);
    if (!party.ok) return { state: "unreadable" };
    if (!party.value) return { state: "not_ready", why: "no_party" };
    const r = await store.getRecipient(party.value);
    if (!r.ok) return { state: "unreadable" };
    if (!r.value) return { state: "not_ready", why: "no_recipient" };
    const why = storedRecipientRefusal(r.value);
    return why ? { state: "not_ready", why } : { state: "ready" };
  } catch {
    return { state: "unreadable" };
  }
}

/** The production reader over a service-role client. */
export function buddyPaymentReadiness(db: any, buddyUserId: string): Promise<BuddyPaymentReadiness> {
  return readBuddyPaymentReadiness(supabaseBookingPaymentStore(db), buddyUserId);
}

/**
 * The PUBLISH door, for the buddy themself: creating or activating something a
 * traveller can book (an offer on a request, a package, "available now").
 * Writes the refusal and returns false, or returns true. The buddy is told what
 * THEY must do; nothing here reaches a traveller.
 */
export async function requireBuddyPaymentReadyToPublish(
  db: any,
  res: any,
  buddyUserId: string,
  read: (db: any, buddyUserId: string) => Promise<BuddyPaymentReadiness> = buddyPaymentReadiness,
): Promise<boolean> {
  const r = await read(db, buddyUserId);
  if (r.state === "ready") return true;
  if (r.state === "unreadable") {
    res.status(503).json({
      error: "payout_status_unavailable",
      retryable: true,
      message: "We couldn't confirm your payout setup right now, so nothing was published. Please try again shortly.",
    });
    return false;
  }
  res.status(403).json({
    error: "payout_setup_required",
    message: "Finish setting up payouts before you publish. Travellers can book you once your payout account is verified.",
  });
  return false;
}
