/**
 * What a payer is told when a trip or a review ends for them while a Trail payment they started has
 * no outcome yet. Ending one does not end the other, and nothing here says that money came back.
 *
 *   pending  the payment may still complete.
 *   unknown  the server could not read it. That is not the same as having none.
 */
export type TrailPaymentNotice = 'pending' | 'unknown';

export const TRAIL_PAYMENT_TITLE: Record<TrailPaymentNotice, string> = {
  pending: 'Trail payment still pending',
  unknown: 'Trail payments not checked',
};
export const TRAIL_PAYMENT_TEXT: Record<TrailPaymentNotice, string> = {
  pending: 'Your Trail payment is still pending and may still go through. It was not cancelled or refunded.',
  unknown: 'We could not check your Trail payments. One that was already started may still go through. This did not cancel or refund any payment.',
};
/** Only the two words the server uses. Anything else says nothing. */
export const trailPaymentNotice = (value: unknown): TrailPaymentNotice | undefined =>
  value === 'pending' || value === 'unknown' ? value : undefined;
