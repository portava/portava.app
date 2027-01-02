/**
 * What the Rent-a-Buddy payment slice needs, as one injectable bundle, and the
 * tagged answer every operation in it gives an HTTP route.
 */
import type { PaymentProvider } from "../PaymentProvider.js";
import type { TaxProvider } from "../TaxProvider.js";
import type { BookingPartyEligibility } from "../../../lib/rentBuddyIdentityEligibility.js";
import type { ObligationRecords } from "./changeObligation.js";
import type { ChangeRecords } from "./changeRecords.js";
import type { ConfirmedTransfers } from "./confirmedTransfers.js";
import type { DuplicateDecisions } from "./duplicateDecisions.js";
import type { BookingForPayment, BookingPaymentStore, Read } from "./model.js";
import type { PaymentLedgerPort } from "./ledgerPostings.js";

export interface PaymentSliceDeps {
  /** The configured provider, already guarded and policy-wrapped by providerRegistry.ts. */
  readonly provider: PaymentProvider;
  /** The registered tax provider (TaxProvider.taxProviderOrNone). */
  readonly tax: TaxProvider;
  readonly store: BookingPaymentStore;
  readonly ledger: PaymentLedgerPort;
  /** services/payments/readiness.ts — payment, key, certification, markets and tax, all at once. */
  readonly paymentsOperational: () => { readonly operational: boolean; readonly reason: string };
  /** Both people: current REAL identity, adult, not restricted (lib/rentBuddyIdentityEligibility.ts). */
  readonly bookingParties: (booking: BookingForPayment & { readonly travelerId: string }) => Promise<BookingPartyEligibility>;
  /** Current identity verification of one person, for payout eligibility. */
  readonly personVerified: (userId: string) => Promise<"verified" | "not_verified" | "unreadable">;
  /**
   * The service price the two people agreed on after the booking was made, or null when it was never changed. DRAFT: set only
   * where the agreed-price records are installed. Without it the booking's own price counts, as before.
   */
  readonly agreedServiceMinor?: (bookingId: string) => Promise<Read<number | null>>;
  /**
   * The database's last check of a first payment, directly before the provider is asked to take it (rab_clear_first_capture).
   * DRAFT: set only where it is installed. The payer then gets the provider's client secret only after it.
   */
  readonly clearFirstCapture?: (paymentId: string, actorUserId: string) => Promise<Read<{ readonly refused: string } | { readonly cleared: string }>>;
  /** Agreed changes of a booking and what they give back (changeRecords.ts). Absent until their tables exist: then no booking has any. */
  readonly changes?: ChangeRecords;
  /** Finance's decisions about second payments (duplicateDecisions.ts). Absent until their table exists: then nothing is decided, and such a booking waits. */
  readonly duplicates?: DuplicateDecisions;
  /** Bank transfers that Finance confirmed in place of a failed refund (confirmedTransfers.ts). Absent until their records exist: then none is. */
  readonly transfers?: ConfirmedTransfers;
  /** What a changed booking still has to pay, for the capture side to read (changeObligation.ts). Absent until its table exists. */
  readonly obligations?: ObligationRecords;
  readonly newId: () => string;
  readonly now: () => Date;
}

/**
 * The time to write on a row that was read with `held`: now, and always later than what it held, whatever the clocks say.
 * A compare-and-set on `updatedAt` then never takes a row that somebody has written since for the one it read.
 */
export const stampAfter = (held: string, now: Date): string => new Date(Math.max(now.getTime(), Date.parse(held) + 1)).toISOString();

/** What an operation answers. `httpStatus` is the route's; `body` is safe to return as-is. */
export interface SliceOutcome<B = Record<string, unknown>> {
  readonly httpStatus: number;
  readonly body: B;
}

export function outcome<B extends Record<string, unknown>>(httpStatus: number, body: B): SliceOutcome<B> {
  return { httpStatus, body };
}

/** The user-facing refusal shape every route in the slice uses. Never a provider detail, key or raw config. */
export function refusal(httpStatus: number, error: string, message: string, extra: Record<string, unknown> = {}): SliceOutcome {
  return { httpStatus, body: { error, message, ...extra } };
}
