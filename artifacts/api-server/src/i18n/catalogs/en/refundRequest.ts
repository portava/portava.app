/** What stands in a traveller's refund request around their own words (services/payments/bookingPayments/refundRequests.ts). Stored in English, because support reads it too, and translated for the traveller: refundDetailsForReader in services/rentBuddy/buddyTexts.ts. */
export const refundRequest = {
  reason: "Reason: {reason}",
  cancelled: "The booking was cancelled",
  noShow: "The Buddy did not come",
  notAsAgreed: "The service was not as agreed",
  wrongCharge: "The amount or the number of payments is wrong",
  other: "Something else",
  addedAt: "Added {at} UTC: {said}",
  addedByPortava: "Added by Portava: this booking was cancelled, and money was taken for it.",
} as const;
