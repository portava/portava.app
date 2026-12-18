/**
 * Payment attempts that the provider can still capture, and how one is ended.
 *
 * The provider captures a confirmed payment by itself, and it keeps an intent open after a payment method failed on it:
 * the payer's card form can confirm it again, whatever this slice has recorded. So an attempt is over only when the
 * provider answers that it is canceled, and nobody is told that a payment was cancelled before that (owner decision,
 * 2026-12-18).
 */
import { intentHandle, type CancelReason, type PaymentIntentState } from "../PaymentProvider.js";
import type { PaymentSliceDeps } from "./deps.js";
import type { BookingPaymentRecord } from "./model.js";

/** rab_rescue_finance_state (4392) asks the same in SQL. An attempt still `creating` may have an intent nobody recorded. */
export const mayStillBeTaken = (p: Pick<BookingPaymentRecord, "state" | "intentRef" | "intentState" | "amountCapturedMinor" | "providerCancelOwed">): boolean =>
  p.amountCapturedMinor === 0 &&
  (p.providerCancelOwed || (p.state !== "canceled" && p.intentState !== "canceled" && (p.intentRef !== null || p.state === "creating")));

export type Ending =
  | { readonly ended: true }
  /** `answered`: the provider answered, and the attempt is not canceled. Otherwise it did not do what was asked. */
  | { readonly ended: false; readonly answered: boolean; readonly retriable: boolean; readonly reason: string };

const CAN_BE_ENDED: readonly PaymentIntentState[] = ["requires_payment_method", "requires_confirmation", "requires_action", "requires_capture"];

/**
 * Ask the provider to end one attempt. Only its own answer that the intent is canceled, with nothing captured, counts.
 *
 * The provider repeats its first answer to a key for a day, a refusal included: an attempt that could not be ended while
 * its bank check ran would look impossible to end long after that check failed. So after a refusal the intent is read,
 * and when it can be ended now it is asked again under a new key. Ending an intent twice moves nothing.
 */
export async function endAttempt(
  deps: PaymentSliceDeps,
  p: Pick<BookingPaymentRecord, "idempotencyKey" | "intentRef" | "chargeModel" | "recipientRef">,
  reason: CancelReason,
): Promise<Ending> {
  if (!p.intentRef) return { ended: false, answered: true, retriable: false, reason: "intent_unknown" };
  const intent = intentHandle({ intentRef: p.intentRef, chargeModel: p.chargeModel, recipientRef: p.recipientRef });
  const idempotencyKey = `${p.idempotencyKey}:cancel`;
  let r = await deps.provider.cancelPaymentIntent({ idempotencyKey, intent, reason });
  if (r.status === "failed" && (r.reason === "illegal_state" || r.reason === "idempotency_conflict")) {
    r = await deps.provider.getPaymentIntent(intent);
    if (r.status === "ok" && CAN_BE_ENDED.includes(r.value.state)) {
      r = await deps.provider.cancelPaymentIntent({ idempotencyKey: `${idempotencyKey}:${deps.newId()}`, intent, reason });
    }
  }
  if (r.status !== "ok") {
    return { ended: false, answered: false, retriable: r.status === "unavailable" || (r.status === "failed" && r.retriable), reason: r.status === "requires_action" ? r.status : r.reason };
  }
  if (r.value.intentRef === p.intentRef && r.value.state === "canceled" && r.value.amountCapturedMinor === 0) return { ended: true };
  return { ended: false, answered: true, retriable: false, reason: r.value.state };
}

/**
 * End every one of a booking's payments that can still be captured, and record each that ended. Returns those that did not
 * end, with why: while there is one, money can still be taken. It refunds nothing and leaves the booking as it is, so a
 * caller that says "cancelled" reads the payments once more first (refunds.ts).
 */
export async function endOpenAttempts(deps: PaymentSliceDeps, payments: readonly BookingPaymentRecord[], reason: CancelReason): Promise<ReadonlyArray<Extract<Ending, { ended: false }>>> {
  const left: Array<Extract<Ending, { ended: false }>> = [];
  for (const p of payments.filter(mayStillBeTaken)) {
    const r = await endAttempt(deps, p, reason);
    if (!r.ended) { left.push(r); continue; }
    const w = await deps.store.updatePayment(p.id, { state: "canceled", providerCancelOwed: false, intentState: "canceled", updatedAt: deps.now().toISOString() });
    if (!w.ok) left.push({ ended: false, answered: false, retriable: true, reason: "store_unavailable" });
  }
  return left;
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
