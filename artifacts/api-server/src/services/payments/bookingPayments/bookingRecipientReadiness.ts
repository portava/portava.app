import type { PaymentProvider } from "../PaymentProvider.js";
import { getPaymentProvider } from "../providerRegistry.js";
import type { BookingPaymentStore } from "./model.js";
import { disconnectedRecipient, recipientRecord, recipientRefusal, storedRecipientRefusal } from "./recipientProof.js";
import type { BuddyPaymentReadiness } from "./recipientReadiness.js";
import { supabaseBookingPaymentStore } from "./supabaseStore.js";

type BookingReadStore = Pick<BookingPaymentStore, "partyForProfile" | "getRecipient" | "updateExistingRecipient">;

export async function recheckBookingRecipient(
  store: BookingReadStore, provider: Pick<PaymentProvider, "id" | "validateRecipient">, userId: string,
): Promise<BuddyPaymentReadiness> {
  try {
    const party = await store.partyForProfile(userId);
    if (!party.ok) return { state: "unreadable" };
    if (!party.value) return { state: "not_ready", why: "no_party" };
    const cached = await store.getRecipient(party.value);
    if (!cached.ok) return { state: "unreadable" };
    const account = cached.value;
    if (!account) return { state: "not_ready", why: "no_recipient" };
    const storedRefusal = storedRecipientRefusal(account);
    if (storedRefusal) return { state: "not_ready", why: storedRefusal };
    if (account.provider !== provider.id || !account.recipientRef) return { state: "unreadable" };

    const observedAt = new Date().toISOString();
    const current = await provider.validateRecipient(account.recipientRef);
    if (current.status === "unavailable") return { state: "unreadable" };
    if (current.status === "failed") {
      if (current.reason !== "not_found") return { state: "unreadable" };
      const saved = await store.updateExistingRecipient(disconnectedRecipient(account, observedAt));
      return saved.ok ? { state: "not_ready", why: "no_recipient" } : { state: "unreadable" };
    }
    const snap = current.value;
    if (!snap || snap.livemode || snap.recipientRef !== account.recipientRef) return { state: "unreadable" };
    const saved = await store.updateExistingRecipient(recipientRecord(account.partyId, provider.id, snap));
    if (!saved.ok) return { state: "unreadable" };
    if (!saved.value) return { state: "not_ready", why: "no_recipient" };
    const why = recipientRefusal(snap) ?? storedRecipientRefusal(saved.value);
    if (why) return { state: "not_ready", why };
    return current.status === "ok" ? { state: "ready" } : { state: "not_ready", why: "onboarding_incomplete" };
  } catch {
    return { state: "unreadable" };
  }
}

export function buddyBookingPaymentReadiness(db: any, buddyUserId: string): Promise<BuddyPaymentReadiness> {
  return recheckBookingRecipient(supabaseBookingPaymentStore(db), getPaymentProvider(), buddyUserId);
}
