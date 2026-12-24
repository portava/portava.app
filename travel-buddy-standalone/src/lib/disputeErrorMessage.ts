// Maps dispute-endpoint error codes (POST /api/rent-a-buddy/bookings/:id/dispute)
// to user-facing messages. The server returns dedicated 409 codes so the client
// can distinguish "already in process" from "wrong state".

export const DISPUTE_ERROR_MESSAGES: Record<string, string> = {
  no_show_in_progress:
    tr('buddyBooking.aNoShowReportAlreadyOpenWill'),
  already_disputed: tr('buddyBooking.thisBookingAlreadyUnderDispute'),
  invalid_transition: tr('buddyBooking.thisBookingCantDisputedCurrentState'),
  dispute_window_expired:
    tr('buddyBooking.theDisputeWindowHasClosedBookingHas'),
};

const GENERIC_DISPUTE_ERROR = tr('buddyBooking.couldNotOpenDisputePleaseTryAgain');

export function disputeErrorMessage(code: string | null | undefined): string {
  if (code && DISPUTE_ERROR_MESSAGES[code]) return DISPUTE_ERROR_MESSAGES[code];
  return GENERIC_DISPUTE_ERROR;
}

import { tr } from '../i18n/index.ts';
