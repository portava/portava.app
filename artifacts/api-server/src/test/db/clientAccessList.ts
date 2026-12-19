/**
 * Everything the app's public key (anon) or a signed-in person (authenticated) may do to the
 * database without the API. clientDatabaseAccess.db.test.ts compares it with the catalog and fails
 * on any other right and any other policy on these tables.
 *
 * To add something: the app must really read it itself, the columns must be named, and a restrictive
 * policy must tie the row to the person. Everything else belongs in an API route.
 */
export const CLIENT_READS: Record<string, { columns: string[]; policies: string[] }> = {
  trips: {
    columns: ["id", "owner_id", "title", "destination_city", "destination_country", "neighborhoods", "start_date", "end_date",
      "status", "visibility", "travel_style", "open_to_meet", "cover_url", "cover_media_type", "progress", "trip_type", "timezone",
      "destination_lat", "destination_lng", "destination_place_id", "trip_notes", "show_on_profile", "show_in_discovery",
      "allow_friend_suggestions", "allow_trip_crew_invites", "allow_join_requests", "show_exact_dates", "show_destination_city",
      "delayed_posting_default", "precise_location_visible", "plan_edit_permission", "show_header_publicly"],
    // trips_insert_test goes with 4396; without INSERT it admits nobody.
    policies: ["trips_client_scope", "trips_delete", "trips_insert", "trips_insert_test", "trips_select", "trips_update"],
  },
  trip_members: {
    columns: ["trip_id", "user_id", "role"],
    policies: ["trip_keep_inactive_memberships", "trip_members_client_scope", "trip_members_delete", "trip_members_insert", "trip_members_select"],
  },
  profiles: {
    columns: ["id", "handle", "avatar_url", "verified", "current_city", "is_private", "role", "account_status"],
    policies: ["profiles_client_scope", "profiles_insert", "profiles_select", "profiles_update"],
  },
  user_follows: {
    columns: ["follower_id", "following_id", "created_at"],
    policies: ["follows_delete", "follows_insert", "user_follows_client_scope", "user_follows_own_read", "user_follows_own_write"],
  },
  circles: {
    columns: ["id", "name", "owner_id"],
    policies: ["circles_client_scope", "circles_owner_write", "circles_read", "circles_svc"],
  },
  rent_buddy_fee_rules: {
    columns: ["buddy_level", "platform_fee_basis_points", "traveler_service_fee_usd", "traveler_service_fee_pct"],
    policies: ["rb_fee_rules_read", "rb_fee_rules_svc", "rent_buddy_fee_rules_client_scope"],
  },
  rent_buddy_packages: {
    columns: ["id", "title", "category", "city", "price_usd", "max_group", "duration_h", "admin_review_status", "created_at", "buddy_id"],
    policies: ["rb_pkg_read", "rb_pkg_svc", "rent_buddy_packages_client_scope"],
  },
};

/** Policies outside public that name a client role: uploads to one's own folder and one private channel. */
export const CLIENT_POLICIES_OUTSIDE_PUBLIC = [
  "realtime.messages.media_generation_no_client_send", "realtime.messages.media_generation_receive",
  "realtime.messages.media_generation_receive_isolation", "storage.objects.client_files_good_standing_delete",
  "storage.objects.client_files_good_standing_insert", "storage.objects.media_retention_namespace",
  "storage.objects.post_media_storage_owner_delete", "storage.objects.post_media_storage_owner_insert",
  "storage.objects.recording_original_delete", "storage.objects.recording_original_insert",
  "storage.objects.recording_original_update", "storage.objects.stamp_artwork_public_read",
];

/**
 * Functions that run with their owner's rights and that a client may call. Row policies call them, so
 * the caller needs the right. Each answers yes or no about the caller, a trip id, or the caller's own
 * rows. A new one needs a reason here, or REVOKE ... FROM PUBLIC, anon, authenticated.
 */
export const CLIENT_OWNER_RIGHTS_FUNCTIONS: string[] = [
  ...[
    "authz.accepted_trip_ids(u_id uuid)",
    "authz.accepted_trip_role(t_id uuid)",
    "authz.can_see_location(viewer uuid, target uuid)",
    "authz.geofence_trip_id(g_id uuid)",
    "authz.in_accepted_circle(viewer uuid, target uuid)",
    "authz.is_accepted_trip_member(t_id uuid, u_id uuid)",
    "authz.is_active_thread_member(p_thread_id uuid)",
    "authz.is_blocked(a uuid, b uuid)",
    "authz.is_meetup_invitee(p_meetup_id uuid)",
    "authz.is_trip_crew(t_id uuid)",
    "authz.plan_item_audience_admits(p_item_id uuid, p_trip_id uuid)",
    "authz.plan_item_stop_visible(p_source_id text, p_trip_id uuid)",
    "authz.private_anchor_granted(p_item_id uuid, p_owner_id uuid, p_trip_id uuid)",
    "authz.route_leg_endpoints_visible(p_from_stop_id uuid, p_to_stop_id uuid, p_trip_id uuid)",
    "authz.shares_accepted_trip(other_id uuid)",
    "authz.trail_review_visible(p_trail_id uuid)",
    "authz.viewer_in_call(p_call_id uuid)",
    "public.auth_uid_has_event_role(eid uuid, roles event_role_type[])",
    "public.auth_uid_has_event_rsvp(eid uuid, statuses event_rsvp_status[])",
    "public.auth_uid_is_event_cohost(eid uuid)",
    "public.auth_uid_is_event_host(eid uuid)",
    "public.can_see_post(p_id uuid)",
    "public.can_see_postcard(pc_id uuid)",
    "public.can_see_trip(t_id uuid)",
    "public.canonical_place_is_visible(p_id uuid)",
    "public.discovery_place_is_visible(p_id uuid, p_canonical_id uuid, p_osm_id text)",
    "public.viewer_is_blocked(target_id uuid)",
  ].flatMap((f) => [`anon ${f}`, `authenticated ${f}`]),
  ...[
    "authz.caller_in_circle_of(owner uuid)",
    "authz.caller_in_good_standing()",
    "authz.caller_is_admin()",
    "authz.trip_chat_return_visible(p_thread uuid, p_created timestamp with time zone)",
    "public.can_post_to_trip(t_id uuid)",
    "public.intel_self_contributor_tokens()",
    "public.is_accepted_trip_member(t_id uuid)",
    "public.post_media_path_is_moderated(p text, owner_id uuid)",
    "public.user_is_event_participant(eid uuid)",
  ].map((f) => `authenticated ${f}`),
];
