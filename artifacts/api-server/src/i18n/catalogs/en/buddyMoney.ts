/** What the Rent a Buddy answers say about money: earnings, a quote, a payment, a refund (routes/rentABuddy*.ts, services/payments/bookingPayments). Written in English there and translated on the way out: services/rentBuddy/buddyTexts.ts. */
export const buddyMoney = {
  // Earnings of a Buddy (lib/rentBuddyCollectedMoney.ts, routes/rentABuddyMarketplace.ts)
  nothingCollected: "No payment has been collected: in-app charging is not connected, so every collected total is 0.",
  someCollected: "Bookings paid in app show what was credited to you, after commission, refunds and disputes. Other bookings, and the fee shown, are estimates.",
  allEstimates: "All figures are estimates.",
  cashNotCharged: "Cash balance is tracked but not charged.",
  payoutsNotConnected: "Payout system not connected.",
  notPaidOut: "Estimated — payout not processed",
  credited: "Paid in app — credited after commission, refunds and disputes",
  taxNote: "Tax documents are not available yet. Please keep your own records of earnings for tax purposes. A tax summary feature is planned for a future release.",
  // The lines of a quote and its refund rule (bookingQuote.ts, checkout.ts)
  service: "Service price",
  tip: "Tip (100% to your Buddy, no platform commission)",
  tax: "Tax",
  total: "Total charged now",
  commission: "Portava commission ({rate} of the service price, paid from it — not added to your total)",
  buddyReceives: "Your Buddy receives (service after commission, plus any tip)",
  refundPolicy: "Full refund if your Buddy cancels, the service is unavailable, a safety report is upheld, or you cancel before the service starts. After the service starts, contact support. Fees are refunded with the payment when a refund applies.",
  paymentSubmitted: "Payment submitted. Your booking is marked paid when the payment provider confirms it.",
  bankConfirms: "Your bank still has to confirm the payment you started earlier, with the card you used then. A card you chose now is not used.",
  // Refunds (refunds.ts, cancelledBookingStop.ts). "Final" only when the payment provider has confirmed it.
  refundIssued: "Refund issued. It is final when the payment provider confirms it.",
  refundIssuedBefore: "This refund was already issued.",
  refundAskedBefore: "This refund was already asked for. It is final when the payment provider confirms it.",
  pendingCancelled: "The pending payment was cancelled. You were not charged.",
  pendingCancelledOtherStays: "The pending payment was cancelled. It was not charged. Nothing was changed about what was paid before.",
  stillOpen: "Another payment attempt for this booking is still open with the payment provider and may still go through. Ask again shortly to have it cancelled.",
  nothingToAsk: "Nothing else has to be asked for now.",
} as const;
