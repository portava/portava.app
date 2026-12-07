import type { RecipientSnapshot } from "../PaymentProvider.js";
import type { RecipientRecord } from "./model.js";

export type RecipientProof = Pick<RecipientRecord, "onboarding" | "chargesEnabled" | "payoutsEnabled" | "transfersActive" | "cardPaymentsActive">;

export function recipientRefusal(row: RecipientProof) {
  if (row.onboarding !== "verified") return "onboarding_incomplete";
  if (row.chargesEnabled !== true) return "charges_disabled";
  if (row.payoutsEnabled !== true) return "payouts_disabled";
  if (row.transfersActive !== true || row.cardPaymentsActive !== true) return "capability_inactive";
  return null;
}

export type StoredRecipientProof = RecipientProof & Pick<RecipientRecord, "providerUpdatedAt">;

export function storedRecipientRefusal(row: StoredRecipientProof) {
  const why = recipientRefusal(row);
  if (why) return why;
  return row.providerUpdatedAt && Number.isFinite(Date.parse(row.providerUpdatedAt)) ? null : "missing_observation";
}

export function recipientRecord(partyId: string, provider: string, snap: RecipientSnapshot): RecipientRecord {
  return {
    partyId, provider, recipientRef: snap.recipientRef, country: snap.country, settlementCurrency: snap.settlementCurrency,
    onboarding: snap.onboarding, chargesEnabled: snap.chargesEnabled, payoutsEnabled: snap.payoutsEnabled,
    transfersActive: snap.transfersActive === true, cardPaymentsActive: snap.cardPaymentsActive === true,
    requirementsDue: [...snap.requirementsDue], providerUpdatedAt: snap.updatedAt,
  };
}

// Migration 4030 also enforces this under the row lock. A conflicting observation
// at exactly the same instant must never reopen a recipient after a restriction.
export function olderRecipientProof(candidate: RecipientRecord, held: RecipientRecord): boolean {
  if (!held.providerUpdatedAt) return false;
  if (!candidate.providerUpdatedAt) return true;
  const previous = Date.parse(held.providerUpdatedAt);
  const next = Date.parse(candidate.providerUpdatedAt);
  return !Number.isFinite(next) || next < previous ||
    (next === previous && recipientRefusal(held) !== null && recipientRefusal(candidate) === null);
}

export function disconnectedRecipient(held: RecipientRecord, observedAt: string): RecipientRecord {
  return {
    ...held, onboarding: "restricted", chargesEnabled: false, payoutsEnabled: false,
    transfersActive: false, cardPaymentsActive: false, providerUpdatedAt: observedAt,
  };
}
