/**
 * Claims audit:schema must not report as missing: "GRANT ... TO anon / authenticated" statements of
 * older migrations that 4399_client_database_access.sql took back for every table the app does not
 * read itself (rent_buddy_packages keeps columns only, which the audit cannot see). 4399's own
 * postcondition asserts that they are gone. auditSchemaAuthzResolution.test.ts holds every entry to
 * a GRANT that is still in a migration and to 4399. Delete an entry together with its closure.
 */
/** SELECT was granted to both roles. */
const BOTH = [
  "buddy_services", "discovery_places", "freshness_policies", "geo_zones", "hidden_gems",
  "local_guide_profiles", "passport_memories", "passport_stamps", "rent_buddy_addons", "rent_buddy_packages",
  "rent_buddy_profiles", "sources",
] as const;
/** SELECT was granted to signed-in people only. */
const SIGNED_IN = [
  "airport_fact_observations", "airport_profiles", "availability_windows", "canonical_event_families",
  "canonical_events", "content_trails", "event_passport_shares", "hidden_gem_visits", "intel_confirmations",
  "intel_contribution_consent", "intel_observations", "intel_presence_verifications",
  "layover_certified_computations", "layover_events", "layover_plan_stops", "layover_recommendations",
  "layover_sessions", "map_personal_protected_places", "media_intent_signals", "memory_domain_events",
  "memory_relations", "rent_buddy_applications", "route_flow_contribution_consent", "trail_edges",
  "trail_follows", "trails", "trip_commitment_recurrences", "trip_commitments", "trip_decisions",
  "trip_disruptions", "trip_legs", "trip_plan_participants", "trip_presence_current", "trip_proposal_votes",
  "trip_reservation_events", "trip_stages", "trip_transport_policies", "trip_transport_segments",
] as const;

export const CLIENT_GRANTS_CLOSED_BY_4399: readonly string[] = [
  ...BOTH.flatMap((t) => [`grant:${t}.anon.select`, `grant:${t}.authenticated.select`]),
  ...SIGNED_IN.map((t) => `grant:${t}.authenticated.select`),
  "grant:hidden_gem_contributions.authenticated.insert", "grant:hidden_gem_contributions.authenticated.select",
  ...["select", "insert", "update", "delete"].map((p) => `grant:passport_travel_dna_prefs.authenticated.${p}`),
];

/** Tables 4399 closed that hold what one person may not see or change of another. The whole list is in 4399;
 *  src/test/db/clientDatabaseAccess.db.test.ts holds every table of the schema to it, new ones too. */
export const CLOSED_BY_4399 = [
  "rent_buddy_profiles", "trip_notes", "trip_documents", "trip_saved_places", "trip_checklists",
  "trip_checklist_items", "trip_destinations", "circle_memberships", "event_invites", "posts_comments",
  "rent_buddy_safety_events", "rent_buddy_reviews", "event_reviews", "reviews", "rent_buddy_tag_consents",
  "trip_reservations", "meetups", "meetup_invites", "route_plans", "route_stops", "safe_return_sessions",
  "posts", "highlights", "passport_stamps", "passport_memories", "rent_buddy_availability",
  "buddy_availability_exceptions", "event_share_links", "event_posts", "event_media", "messages",
  "rent_buddy_safety_checkins", "trip_crew_location_sessions", "trip_crew_location_events",
  "hidden_gem_verifications", "hashtag_usage", "story_replies", "posts_likes", "trip_join_requests",
  "passport_stamps_gps", "local_guide_contributions", "event_rsvps", "events", "user_friendships",
  "user_locations", "user_location_privacy", "map_pins",
] as const;
