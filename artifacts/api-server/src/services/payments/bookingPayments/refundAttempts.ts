/**
 * What the refunds recorded on one charge still owe the traveller.
 *
 * A refund the provider took can fail at the bank days later. The money comes back to the Buddy's balance, and the
 * traveller is still owed it. It stays out of payouts until the refund is asked for again, or until Finance decides that
 * it is not (4393, rab_close_failed_refund). rab_refund_attempts and rab_refund_position in 4393 are the same rule in SQL.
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
 * and neither repeated nor given up. Nothing more than the charge has left. Money given back some other way counts, unless
 * it already covered a refund that Finance gave up.
 */
export const refundOwedMinor = (p: Counted, refunds: readonly RefundRecord[]): number =>
  Math.max(0, refundDecidedMinor(p, refunds) - returnedMinor(p, refunds));

const returnedMinor = (p: Counted, refunds: readonly RefundRecord[]): number =>
  Math.max(0, p.amountRefundedMinor - refunds.reduce((sum, r) => sum + (r.notRepeatedBy ? (r.amountMinor ?? p.amountCapturedMinor) - (r.givenUpMinor ?? 0) : 0), 0));

/** It failed, and nobody has asked for it again or given it up. For the last attempt of a request. */
export const undecidedFailure = (r: Pick<RefundRecord, "state" | "notRepeatedBy">): boolean => (r.state === "failed" || r.state === "canceled") && !r.notRepeatedBy;

type Counted = Pick<BookingPaymentRecord, "amountCapturedMinor" | "amountRefundedMinor">;

/** What Finance decided not to send again on this charge: the traveller has it some other way, or is not owed it. */
export const givenUpMinor = (refunds: readonly RefundRecord[]): number => refunds.reduce((sum, r) => sum + (r.givenUpMinor ?? 0), 0);

/** What was decided to go back on this charge in all, and not given up. */
export const refundDecidedMinor = (p: Counted, refunds: readonly RefundRecord[]): number =>
  Math.min(p.amountCapturedMinor, lastAttempts(refunds).reduce((sum, r) => sum + (r.notRepeatedBy ? 0 : r.amountMinor ?? p.amountCapturedMinor), 0));

/**
 * One failed and nobody has decided about it, and the charge's total counts money that no refund here explains. Either the
 * provider still counts the failed one, or somebody gave it back by hand: only a person can tell, so the charge waits.
 * The report names it as refund_failed_still_counted.
 */
export function failedStillCounted(p: Counted, refunds: readonly RefundRecord[]): boolean {
  const explained = refunds.reduce((sum, r) => sum + (r.state === "succeeded" ? r.amountMinor ?? p.amountCapturedMinor : 0), 0);
  return returnedMinor(p, refunds) > explained && lastAttempts(refunds).some(undecidedFailure);
}
