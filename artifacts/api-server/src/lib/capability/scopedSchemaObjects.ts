/** Only these individual objects have a reviewed failure path at the query site. */
export const scopedSchemaObjects = {
  trailSuggestionDecision: ["trail_decide_suggestion()"],
  peopleNames: ["discovery_people_name_matches()"],
  tagConversation: ["reciprocal_tag_dm_peers()"],
  tagDisplay: ["tag_display_revision", "tag_display_revision.revision", "tag_display_revision.singleton"],
  tagBinding: ["tags.mention_token_digest"],
  mediaDescription: ["post_media.caption", "post_media.alt_text"],
  paymentRecipient: ["rent_buddy_payment_recipients.transfers_active", "rent_buddy_payment_recipients.card_payments_active"],
} as const;
export type ScopedSchema = keyof typeof scopedSchemaObjects;
