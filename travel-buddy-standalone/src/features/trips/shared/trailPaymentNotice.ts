/**
 * What a payer is told when a trip or a review ends for them while a Trail payment they started has
 * no outcome yet. Ending one does not end the other, and nothing here says that money came back.
 *
 *   pending  the payment may still complete.
 *   unknown  the server could not read it. That is not the same as having none.
 */
export type TrailPaymentNotice = 'pending' | 'unknown';

export const TRAIL_PAYMENT_TITLE: Record<TrailPaymentNotice, string> = {
  pending: tr('itinerary.trailPaymentStillPending'),
  unknown: tr('itinerary.trailPaymentsNotChecked'),
};
export const TRAIL_PAYMENT_TEXT: Record<TrailPaymentNotice, string> = {
  pending: tr('itinerary.yourTrailPaymentStillPendingMayStill'),
  unknown: tr('itinerary.weCouldNotCheckTrailPaymentsOne'),
};
/** Only the two words the server uses. Anything else says nothing. */
export const trailPaymentNotice = (value: unknown): TrailPaymentNotice | undefined =>
  value === 'pending' || value === 'unknown' ? value : undefined;

import { tr } from '../../../i18n/index.ts';
