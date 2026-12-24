/**
 * Payment attempts that the provider can still capture, and how one is ended.
 *
 * The provider captures a confirmed payment by itself, and it keeps an intent open after a payment method failed on it:
 * the payer's card form can confirm it again, whatever this slice has recorded. So an attempt is over only when the
 * provider answers that it is canceled, and nobody is told that a payment was cancelled before that (owner decision,
 * 2026-12-18).
 */
import { intentHandle, type CancelReason, type CreatePaymentIntentRequest } from "../PaymentProvider.js";
import { quoteBookingCharge, type BookingQuote } from "./bookingQuote.js";
import { stampAfter, type PaymentSliceDeps } from "./deps.js";
import type { BookingPaymentRecord } from "./model.js";

/** rab_rescue_finance_state (4392) asks the same in SQL. An attempt still `creating` may have an intent nobody recorded. */
export const mayStillBeTaken = (p: Pick<BookingPaymentRecord, "state" | "intentRef" | "intentState" | "amountCapturedMinor" | "providerCancelOwed">): boolean =>
  p.amountCapturedMinor === 0 &&
  (p.providerCancelOwed || (p.state !== "canceled" && p.intentState !== "canceled" && (p.intentRef !== null || p.state === "creating")));

export type Ending =
  | { readonly ended: true }
  /** `answered`: the provider answered, and the attempt is not canceled. Otherwise it did not do what was asked. */
  | { readonly ended: false; readonly answered: boolean; readonly retriable: boolean; readonly reason: string };

/**
 * Ask the provider to end one attempt. Only its own answer that the intent is canceled, with nothing captured, counts.
 *
 * The provider repeats its first answer to a key for a day, a refusal and its own error included: an attempt that could not
 * be ended while its bank check ran would look impossible to end long after that check failed. So every asking has its own
 * key. Ending an intent twice moves nothing, and the second answer is a refusal: then the intent is read.
 */
export async function endAttempt(
  deps: PaymentSliceDeps,
  p: Pick<BookingPaymentRecord, "idempotencyKey" | "intentRef" | "chargeModel" | "recipientRef">,
  reason: CancelReason,
): Promise<Ending> {
  if (!p.intentRef) return { ended: false, answered: true, retriable: false, reason: "intent_unknown" };
  const intent = intentHandle({ intentRef: p.intentRef, chargeModel: p.chargeModel, recipientRef: p.recipientRef });
  let r = await deps.provider.cancelPaymentIntent({ idempotencyKey: `${p.idempotencyKey}:cancel:${deps.newId()}`, intent, reason });
  if (r.status === "failed" && r.reason === "illegal_state") r = await deps.provider.getPaymentIntent(intent);
  if (r.status !== "ok") {
    return { ended: false, answered: false, retriable: r.status === "unavailable" || (r.status === "failed" && r.retriable), reason: r.status === "requires_action" ? r.status : r.reason };
  }
  if (r.value.intentRef === p.intentRef && r.value.state === "canceled" && r.value.amountCapturedMinor === 0) return { ended: true };
  return { ended: false, answered: true, retriable: false, reason: r.value.state };
}

/** What the provider is asked to create for this attempt. The same key with the same request answers with the same intent. */
export const creationOf = (p: BookingPaymentRecord, payerProfileId: string, tax: BookingQuote["tax"]): CreatePaymentIntentRequest => ({
  idempotencyKey: p.idempotencyKey,
  reference: { kind: "rent_buddy_booking", id: p.bookingId },
  payerProfileId,
  payerCountry: p.buyerMarket,
  amount: p.amount,
  components: p.components,
  chargeModel: p.chargeModel,
  recipientRef: p.recipientRef,
  recipientCountry: p.sellerMarket,
  platformFee: p.platformFee,
  capture: "automatic",
  tax,
});

/** A checkout records its intent within this time, or it is gone: the provider is given 20 seconds for it (StripeConnectProvider.ts). */
export const CHECKOUT_LEASE_MS = 60_000;

/**
 * An attempt without an intent on record was never handed to the payer: checkout.ts stores the intent before it answers.
 * The intent may be there all the same, when its checkout stopped in between. So the provider is asked for it under the same
 * key, and it is recorded, so that it can be ended like any other. Once the provider has forgotten the key it makes another
 * one, which is then the one that is ended. Returns the attempt as it was when the intent cannot be had.
 */
export async function withIntent(deps: PaymentSliceDeps, p: BookingPaymentRecord): Promise<BookingPaymentRecord> {
  if (p.intentRef || p.state !== "creating" || Math.abs(deps.now().getTime() - Date.parse(p.updatedAt)) < CHECKOUT_LEASE_MS) return p;
  const b = await deps.store.loadBooking(p.bookingId);
  if (!b.ok || !b.value?.travelerId) return p; // nothing is created for a traveller who has left
  const q = await quoteBookingCharge({ serviceMinor: p.components.serviceMinor, tipMinor: p.components.tipMinor, currency: p.amount.currency, buyerMarket: p.buyerMarket, sellerMarket: p.sellerMarket }, deps.tax);
  if (!q.ok) return p;
  const r = await deps.provider.createPaymentIntent(creationOf(p, b.value.travelerId, q.quote.tax)), made = "value" in r ? r.value : undefined;
  if (!made) return p;
  const patch = { intentRef: made.intentRef, intentState: made.state, updatedAt: stampAfter(p.updatedAt, deps.now()) };
  return (await deps.store.updatePaymentIfUnchanged(p.id, p, patch)).ok ? { ...p, ...patch } : p;
}

type StillOpen = Extract<Ending, { ended: false }>;

/**
 * End every one of a booking's payments that can still be captured, and record each that ended. Returns those that did not
 * end, with why: while there is one, money can still be taken. Ending it is then recorded as owed, so that no other payment
 * is opened beside it and the owner's report names it. It refunds nothing and leaves the booking as it is, so a caller that
 * says "cancelled" reads the payments once more first (endBookingAttempts).
 */
export async function endOpenAttempts(deps: PaymentSliceDeps, payments: readonly BookingPaymentRecord[], reason: CancelReason): Promise<readonly StillOpen[]> {
  const left: StillOpen[] = [];
  for (const p of payments.filter(mayStillBeTaken)) {
    const r = await endOne(deps, p, reason);
    if (!r.ended) left.push(r);
  }
  return left;
}

/**
 * The owed mark also stops a checkout that is still creating this attempt: it finds its row changed, hands nothing to the
 * payer, and ends the intent it made (checkout.ts). The mark is written on the row as it was read. When somebody has
 * written it since, such as that checkout with its intent, it is read and ended again.
 */
async function endOne(deps: PaymentSliceDeps, read: BookingPaymentRecord, reason: CancelReason): Promise<Ending> {
  let p = await withIntent(deps, read);
  for (let look = 1; ; look++) {
    const r = await endAttempt(deps, p, reason);
    if (r.ended) {
      const w = await deps.store.updatePayment(p.id, { state: "canceled", providerCancelOwed: false, intentState: "canceled", updatedAt: stampAfter(p.updatedAt, deps.now()) });
      return w.ok ? r : { ended: false, answered: false, retriable: true, reason: "store_unavailable" };
    }
    if (p.providerCancelOwed) return r;
    const w = await deps.store.updatePaymentIfUnchanged(p.id, p, { providerCancelOwed: true, updatedAt: stampAfter(p.updatedAt, deps.now()) });
    if (w.ok || !w.conflict || look === 3) return r;
    const all = await deps.store.listPaymentsForBooking(p.bookingId), now = all.ok ? all.value.find((x) => x.id === p.id) : undefined;
    if (!now) return r;
    // It took money meanwhile, or somebody else ended it.
    if (!mayStillBeTaken(now)) return now.amountCapturedMinor > 0 ? r : { ended: true };
    p = now;
  }
}

export interface AttemptsEnded {
  readonly ok: true;
  /** Those that did not end, with why. */
  readonly left: readonly StillOpen[];
  /** How many may still be taken, as read afterwards: another attempt may have been opened meanwhile. */
  readonly stillOpen: number;
  /** Money was taken while they were being ended. */
  readonly captured: boolean;
}

/**
 * End every open payment attempt of a booking, for a caller that has only the booking's id, or has just `read` its payments.
 * It asks for no refund and leaves the booking as it is. Nothing can be taken any more only when `stillOpen` is 0 and `captured` is false. Not ok: the
 * payments could not be read, before anything was done, or (`asked`) after the provider was asked.
 */
export async function endBookingAttempts(deps: PaymentSliceDeps, bookingId: string, reason: CancelReason, read?: readonly BookingPaymentRecord[]): Promise<AttemptsEnded | { readonly ok: false; readonly asked: boolean }> {
  const first = read ? null : await deps.store.listPaymentsForBooking(bookingId);
  if (first && !first.ok) return { ok: false, asked: false };
  const before = read ?? first!.value, left = await endOpenAttempts(deps, before, reason), after = await deps.store.listPaymentsForBooking(bookingId);
  if (!after.ok) return { ok: false, asked: true };
  const paid = (all: readonly BookingPaymentRecord[]) => all.filter((p) => p.amountCapturedMinor > 0).length;
  return { ok: true, left, stillOpen: after.value.filter(mayStillBeTaken).length, captured: paid(after.value) > paid(before) };
}

/**
 * A booking cannot be replaced while ending a failed attempt of the same request is owed (4392), and nothing else ends one
 * of a booking that is over. So the payer's own replacement does, for these bookings. Only failed attempts marked as owed:
 * whether a payment that is still running ends with its booking is not decided here. It gives no answer: the replacement is
 * asked for again, and the database judges what each attempt is then, one that did not end or took money included.
 */
export async function endOwedAttempts(deps: PaymentSliceDeps, bookingIds: readonly string[]): Promise<void> {
  for (const id of bookingIds) {
    const payments = await deps.store.listPaymentsForBooking(id);
    if (payments.ok) await endOpenAttempts(deps, payments.value.filter((p) => p.state === "failed" && p.providerCancelOwed), "abandoned");
  }
}
