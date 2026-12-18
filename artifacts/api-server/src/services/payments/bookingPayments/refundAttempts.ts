/**
 * What the refunds recorded on one charge still owe the traveller.
 *
 * A refund the provider took can fail at the bank days later. The money comes back to the Buddy's balance, and the
 * traveller is still owed it. It stays out of payouts until the refund is asked for again, or until Finance decides that
 * it is not (4393, rab_close_failed_refund). rab_refund_attempts and rab_refund_owed in 4393 are the same rule in SQL.
 */
import type { BookingPaymentRecord, RefundRecord } from "./model.js";

/** The request an attempt belongs to, and which attempt of it this is. */
export function attemptOf(idempotencyKey: string): { readonly request: string; readonly n: number } {
  const again = /^(.*):again:([0-9]{1,6})$/s.exec(idempotencyKey);
  return again ? { request: again[1]!, n: Number(again[2]) } : { request: idempotencyKey, n: 1 };
}

/** The last attempt of each request. One that was refused before it was sent changes nothing about the one before it. */
export function lastAttempts(refunds: readonly RefundRecord[]): RefundRecord[] {
  const last = new Map<string, RefundRecord>();
  for (const r of refunds) {
    if (r.state === "refused") continue;
    const { request, n } = attemptOf(r.idempotencyKey), held = last.get(request);
    if (!held || n > attemptOf(held.idempotencyKey).n) last.set(request, r);
  }
  return [...last.values()];
}

/**
 * How much was decided to go back on this charge and has not: refunds asked for, confirmed and not booked yet, or failed
 * and neither repeated nor given up. Nothing more than the charge has left. Money given back some other way counts.
 */
export function refundOwedMinor(p: Pick<BookingPaymentRecord, "amountCapturedMinor" | "amountRefundedMinor">, refunds: readonly RefundRecord[]): number {
  const decided = lastAttempts(refunds).reduce((sum, r) => sum + (r.notRepeatedBy ? 0 : r.amountMinor ?? p.amountCapturedMinor), 0);
  return Math.max(0, Math.min(decided, p.amountCapturedMinor) - p.amountRefundedMinor);
}
