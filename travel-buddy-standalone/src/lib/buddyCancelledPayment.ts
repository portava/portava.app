/**
 * What the payer of a cancelled Buddy booking is told about its payment. Cancelling the booking does
 * not cancel the payment, so nothing here says that it did, or that money came back.
 *
 *   pending   it may still be taken.
 *   captured  it was taken, and has not all been refunded.
 *   unknown   the server could not read it. That is not the same as having none.
 */
export type BuddyCancelledPayment = 'pending' | 'captured' | 'unknown';

const TEXT: Record<BuddyCancelledPayment, string> = {
  pending: 'Your payment for this booking is still pending and may still go through. It was not cancelled or refunded.',
  captured: 'Your payment for this booking was taken and has not been fully refunded.',
  unknown: 'We could not check the payment for this booking. One that was already started may still go through.',
};
/** Nothing for a word this version does not know, and nothing when the server says nothing. */
export const buddyCancelledPaymentText = (value: unknown): string | undefined =>
  typeof value === 'string' && Object.hasOwn(TEXT, value) ? TEXT[value as BuddyCancelledPayment] : undefined;
