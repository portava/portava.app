/** Only these individual objects have a reviewed failure path at the query site. */
export const scopedSchemaObjects = {
  localExpertRecognition: ["local_expert_eligible_author()", "record_local_expert_recognition()"],
  trailReport: ["trail_file_report()"],
  trailSuggestionDecision: [
    "trail_decide_suggestion()", "trail_suggestions_for_decision",
    "trail_suggestions_for_decision.id", "trail_suggestions_for_decision.owner_id",
    "trail_suggestions_for_decision.trail_id", "trail_suggestions_for_decision.source_type",
    "trail_suggestions_for_decision.source_id", "trail_suggestions_for_decision.relationship",
    "trail_suggestions_for_decision.signal", "trail_suggestions_for_decision.state",
  ],
  peopleNames: ["discovery_people_name_matches()"],
  bookingServiceEvidence: ["traveler_confirmed_booking_services", "traveler_confirmed_booking_services.booking_id"],
  bookingReferral: ["issue_discovery_booking_links()", "record_booking_referral_tap()", "purge_expired_booking_referral_activity()"],
  mentionNotifications: ["mention_notice_deliverable()", "mention_notice_allowed()"],
  memoryTagInvites: ["memory_tag_recipients()", "memory_invite_participants()", "memory_tag_approval_allowed()", "memory_tag_notice_allowed()"],
  tagConversation: ["reciprocal_tag_dm_peers()"],
  tagDisplay: ["tag_display_revision", "tag_display_revision.revision", "tag_display_revision.singleton"],
  tagBinding: ["tags.mention_token_digest"],
  mediaDescription: ["post_media.caption", "post_media.alt_text"],
  creatorBookingRates: ["manage_creator_booking_rate()", "published_creator_booking_rates()", "rent_buddy_bookings.booking_rate_terms"],
  bookingCommission: ["rent_buddy_bookings.hold_booking_commission"],
  bookingAllocation: ["rent_buddy_bookings.ledger_allocation_version"],
  payoutDispatch: ["claim_rent_buddy_payout_dispatch()"],
  notificationAllowance: ["notification_allowance_settle()"],
  paymentRecipient: ["rent_buddy_payment_recipients.transfers_active", "rent_buddy_payment_recipients.card_payments_active"],
} as const;
export type ScopedSchema = keyof typeof scopedSchemaObjects;
