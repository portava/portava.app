/**
 * What the payer of a Buddy booking is told about its payment, on every cancelled booking and on the refund
 * request. Cancelling the booking only asks the payment provider to end the payment, so one is called cancelled
 * or returned only for the words that say the payment provider confirmed it.
 *
 *   none                  no payment was started in the app.
 *   ended                 the provider ended every attempt and nothing was taken.
 *   returned              everything that was taken came back, and nothing else can be taken.
 *   pending               nothing was taken, and it may still be.
 *   captured              it was taken, and has not all been refunded.
 *   captured_and_pending  the same, and another payment for the booking may still be taken.
 *   returned_and_pending  what was taken came back, and another payment may still be taken.
 *   unknown               the server could not read it. That is not the same as having none.
 */
export type BuddyCancelledPayment = 'none' | 'ended' | 'returned' | 'pending' | 'captured' | 'captured_and_pending' | 'returned_and_pending' | 'unknown';

const TEXT: Record<BuddyCancelledPayment, string> = {
  none: 'No payment was started in the app for this booking.',
  ended: 'The payment for this booking was cancelled by the payment provider. No money was taken.',
  returned: 'The payment for this booking was taken and the money was returned.',
  pending: 'Your payment for this booking is still pending and may still go through. It was not cancelled or refunded.',
  captured: 'Your payment for this booking was taken and has not been fully refunded.',
  captured_and_pending: 'A payment for this booking was taken and has not been fully refunded. Another payment for it is still pending and may also go through.',
  returned_and_pending: 'A payment for this booking was taken and the money was returned. Another payment for it is still pending and may still go through.',
  unknown: 'We could not check the payment for this booking. One that was already started may still go through.',
};
/** Said after it when the Buddy cancelled and the server says what becomes of the money that was taken. */
export type BuddyMoneyBack = 'by_itself' | 'support';
const BACK: Record<BuddyMoneyBack, string> = {
  by_itself: 'Your Buddy cancelled, so the money that was taken is being returned to you. You do not need to ask for it.',
  support: 'Your Buddy cancelled. Our support team checks this payment before any money is returned. You do not need to ask for it.',
};
/** Nothing for a word this version does not know, and nothing when the server says nothing. */
export const buddyCancelledPaymentText = (value: unknown, moneyBack?: unknown): string | undefined => {
  if (typeof value !== 'string' || !Object.hasOwn(TEXT, value)) return undefined;
  const text = TEXT[value as BuddyCancelledPayment];
  return (value === 'captured' || value === 'captured_and_pending') && typeof moneyBack === 'string' && Object.hasOwn(BACK, moneyBack) ? `${text} ${BACK[moneyBack as BuddyMoneyBack]}` : text;
};

/** The provider confirmed it, or there is nothing: no money is held and none can be taken any more. */
export const buddyPaymentSettled = (value: unknown): boolean => value === 'none' || value === 'ended' || value === 'returned';
