import { pr827Root } from '../db/replayHistory.js';
/** Every column of the schema whose name or type lets it hold the name of a file,
 * and that the deletion does not collect, with the reason. Only columns in rows
 * that go with an account, or that lose their owner with it. Rows with no link to
 * the account are not looked at here (D6).
 *
 * The interruption suite compares this list with the live schema. A new column has
 * to be collected (accountFiles.ts) or get a reason, after reading what writes it.
 * The writers were read on 18 December 2026, except where the reason says so. */
const GROUPS: ReadonlyArray<readonly [reason: string, columns: string]> = [
  ['a key, a hash or the number of a record, never a file', `
    compass_cache_invalidations.affected_keys trip_reservation_events.changed_keys
    compass_feed_cache.cache_key compass_sense_nudges.dedupe_key compass_served_recommendations.explanation_key creator_attributions.idempotency_key
    creator_earning_entries.external_ref creator_earning_entries.idempotency_key creator_earning_entries.transaction_key
    creator_ledger_audit_events.idempotency_key devices.public_key event_menu_publications.resource_key
    identity_redaction_requests.reference identity_verifications.provider_verification_ref memory_derivative_registry.scope_key input_selection_history.query_key intel_claim_reviews.policy_ref
    intel_reward_ledger.idempotency_key layover_certified_computations.safe_envelope_ref layover_certified_computations.source_refs
    layover_checkpoints.dedup_key layover_crew_plan_branches.branch_key layover_crews.airport_ref layover_recommendation_supersessions.rec_key
    layover_recommendations.rec_key layover_route_subjects.route_ref media_caption_asr_consents.caption_revision_key
    media_caption_asr_consents.job_revision_key media_caption_manifests.revision_key media_caption_translation_consents.caption_revision_key
    media_caption_translation_consents.job_revision_key media_dedup_groups.bucket_key media_derivative_jobs.revision_key
    media_image_understanding_artifacts.artifact_key memory_command_receipts.idempotency_key messages.content_ref messages.idempotency_key
    passport_travel_dna_prefs.dimension_key postcard_shell_receipts.request_key rab_action_receipts.action_key ranking_config_audit_log.config_key
    ranking_debug_samples.explanation_key rent_buddy_applications.id_verification_ref rent_buddy_bookings.rab_open_key
    rent_buddy_earnings_entries.external_ref rent_buddy_earnings_entries.idempotency_key rent_buddy_earnings_entries.transaction_key
    rent_buddy_training_checklist.item_key roam_media_search_slates.query_key roam_watch_selections.session_key stamp_award_events.idempotency_key
    trails.destination_key trip_autopilot_proposals.dedupe_key trip_readiness_items.dedupe_key trip_reservations.confirmation_ref
    trip_transport_segments.booking_ref`],
  ['facts, settings, scores, ids or counts, in a shape our own code sets', `
    airport_profiles.calibrated_checkpoint_extra buddy_booking_change_requests.current_value compass_feedback.metadata
    compass_feedback_events.metadata compass_live_sessions.context compass_live_sessions.summary compass_recommendation_scores.score_components
    compass_sense_nudges.confidence compass_sense_settings.categories compass_served_recommendations.ranking_factors
    compass_testing_scenarios.scenario compass_user_context_snapshots.signals compass_user_preferences.category_weights
    compass_user_preferences.notification_preferences compass_user_preferences.visibility_sub_controls discovery_shadow_serves.legacy_ids
    discovery_shadow_serves.pde_ids discovery_shadow_serves.pde_stages event_cohosts.permissions event_menu_contexts.interests
    event_menu_history_grants.interests event_trips_group_reviews.scenario event_trips_shadow_proposals.envelope events.recurring_config
    geo_zones.polygon_geojson intel_mission_candidates.evidence_contract layover_checkpoints.metadata layover_compass_actions.result
    layover_constraints.critical_unknowns layover_crew_plan_branches.stops_json layover_events.metadata layover_experience_plans.contract
    layover_experience_plans.stops layover_objective_intents.intent layover_recommendation_supersessions.card layover_recommendations.plan_json
    layover_safe_return_links.certification live_place_recap_sources.provenance live_place_recap_versions.place_snapshot location_sessions.metadata
    media_assets.intelligence_eligibility media_assets.provenance media_assets.subtitle_paths memory_command_receipts.policy_intent
    memory_derivative_registry.payload_json memory_derivative_registry.source_version_json memory_domain_events.payload_json memory_events.metadata memory_events.source_ref memory_evidence.source_ref memory_projections.provenance
    memory_snapshots.engine_versions messages.translated_body_json passport_memories.metadata passport_stamps.artwork_override
    place_governance_actions.after_state place_governance_actions.before_state place_governance_actions.intent place_governance_actions.receipt
    place_profiles.metadata plan_attendance_events.details plan_attendance_events.metadata post_destination_operations.result_json
    rab_action_receipts.receipt rab_inventory_batches.candidates rab_inventory_batches.terms rab_inventory_requests.terms rank_events.features
    ranking_config_audit_log.new_value ranking_config_audit_log.old_value rent_buddy_admin_actions.details
    rent_buddy_applications.availability_blocks rent_buddy_bookings.rab_experience_receipt rent_buddy_bookings.rab_gap_receipt
    rent_buddy_bookings.rab_party_fence rent_buddy_bookings.rab_pilot_rescue_terms rent_buddy_bookings.rab_settlement_terms
    rent_buddy_launch_audit_logs.metadata rent_buddy_marketplace_analytics_events.metadata rent_buddy_offers.rab_gap_plan
    rent_buddy_packages.rab_studio_content rent_buddy_profiles.category_approvals rent_buddy_tips.applied_operations roam_admission_receipts.command roam_admission_receipts.outcome
    roam_assistance_grants.release_result roam_assisted_offers.file_result roam_coord_operations.receipt roam_core_jobs.receipt
    roam_media_search_slates.terms roam_occurrences.activity roam_occurrences.creation_terms roam_trip_links.receipt roam_watch_slates.scope
    route_plan_completed_quotes.binding route_plan_completed_quotes.terms route_plan_quote_requests.binding route_plans.end_location
    route_plans.start_location route_stops.structured_location safe_return_events.metadata shared_moment_audit_events.metadata
    stamp_progress.metadata trail_itinerary_contributions.calendar trail_itinerary_contributions.facts trail_itinerary_quotes.legs
    trail_itinerary_requests.binding trail_itinerary_versions.allocations trip_activity_log.metadata trip_area_preferences.priorities
    trip_availability.open_days trip_crew_location_events.metadata trip_group_review_requests.source trip_group_review_requests.terms
    trip_group_review_responses.facts trip_group_review_responses.native_calendar trip_native_suggestions.envelope trip_readiness_items.action_ref
    trip_reservation_events.payload_json trip_return_invitations.departure trust_admin_actions.metadata user_availability.weekly_days
    user_restrictions.options wall_telemetry_events.payload`],
  ['nothing was seen to put a file in, but not every writer was read', `
    airport_curated_facts.validation_report airport_curated_facts.value airport_profiles.curated_timing_evidence airport_profiles.terminal_info
    compass_admin_weight_sets.weights creator_ledger_audit_events.detail layover_buddy_booking_links.certification layover_objective_facts.value
    ranking_debug_samples.components ranking_debug_samples.score_components trails.canonicalization trip_members.permissions trust_reviews.metadata
    user_deletion_requests.deleted_counts user_deletion_requests.tombstoned_counts age_limit_audit_log.metadata circle_audit_events.metadata
    compass_admin_actions.payload compass_testing_scenarios.last_result event_activity_log.metadata event_menu_legacy_responses.source_bindings
    layover_certified_computations.breakdown layover_certified_computations.estimates layover_certified_computations.input_facts
    layover_certified_computations.inputs layover_return_plans.reason_codes location_trust_events.details memory_snapshots.snapshot
    notification_delivery_attempts.metadata notifications.metadata passport_contribution_events.metadata push_retry_queue.payload
    trip_autopilot_proposals.changes trip_reservations.extraction trust_events.metadata wall_session_intents.structured_intent`],
  ['the request takes any value, and nothing in the app puts an upload there', `
    user_recent_places.place_snapshot wishlist_places.place_data profiles.public_social_links delayed_post_location_events.metadata
    passport_stamps_gps.metadata compass_analytics_events.metadata compass_recent_context.signals compass_recent_context.client_hints
    trip_goals.evidence_json trip_proposals.payload_json trip_disruptions.affected_json trip_meeting_checkpoints.explanation
    buddy_booking_change_requests.proposed_value rent_buddy_applications.social_links rent_buddy_profiles.availability_blocks
    rent_buddy_availability.weekly_blocks rent_buddy_availability.one_time_blocks rent_buddy_availability.vacation_dates
    rent_buddy_match_preferences.raw_answers rent_buddy_match_preferences.safety_prefs rent_buddy_match_scores.inputs
    rent_buddy_search_events.filters rent_buddy_requests.safety_prefs rent_buddy_offers.addons_offered rent_buddy_packages.included_stops
    rent_buddy_packages.stops rent_buddy_reviews.category_ratings rent_buddy_safety_events.metadata rent_buddy_bookings.route_plan
    rent_buddy_route_change_requests.new_stops_json rent_buddy_route_change_requests.old_stops_json`],
  ['only an administrator or our own code writes it, and puts no file in', `
    activity_events.metadata user_stamps.metadata stamp_award_events.criteria_snapshot geo_zones.bounds_json geo_zones.metadata
    feature_flag_audit_log.new_metadata feature_flag_audit_log.old_metadata`],
];
const SINGLE: Readonly<Record<string, string>> = {
  'passport_stamp_styles.style': 'Reviewed 29 December 2026. The strict stamp front schema accepts decoration settings, a date and short text. It has no upload or storage reference. The style row cascades with the earned stamp.',
  ...(pr827Root ? {
    'ranking_debug_incidents.approval_ref': '4054 operator approval ticket identifier, never a storage object',
    'rent_buddy_bookings.booking_rate_terms': '4076 pins a rate edition ID, timestamp and basis points using the database trigger',
    'rent_buddy_package_itineraries.stops': '4045 uses photoId UUIDs. The landmark photo table tracks ownership and expiry separately from these references.',
  } : {}),
  'airport_curated_facts.source_url': 'a link to another site',
  'buddy_booking_events.metadata': 'a copy of the change that was asked for',
  'circles.cover_image_url': 'the circle stays, and whether its cover goes is decision 5',
  'compass_conversation_messages.payload': 'a copy of records that were looked up',
  'compass_feed_cache.payload': 'a copy of covers and place pictures',
  'compass_media_preload_manifest.url': 'no code writes the table',
  'compass_sense_nudges.action_url': 'a link inside the app',
  'discovery_places.header_image_url': 'artwork the app drew (generated-visuals), which belongs to the place',
  'discovery_places.image_url': 'a picture of the place; no request of a person writes it',
  'discovery_places.photos': 'the place stays, and whether its photos go is decision 5',
  'events.cover_url': 'the event stays, and whether its cover goes is decision 5',
  'events.price_url': 'a link to another site',
  'events.ticket_url': 'a link to another site',
  'layover_objective_facts.source_url': 'a link to another site',
  'media_asset_lifecycle_events.details': 'the asset pass reads these paths itself (media_permanent_purge_paths, 4041)',
  'media_assets.hls_path': 'no code writes it',
  'media_assets.public_url': 'the address of storage_path on the same row',
  'media_assets.recovery_snapshot': 'a copy of public_url and thumbnail_path on the same row',
  'media_assets.thumbnail_url': 'the address of thumbnail_path on the same row',
  'media_caption_manifests.object_path': 'the canonical cleanup lists and removes the caption folder of each asset',
  'media_derivative_jobs.result': 'a copy of the path of its asset, and of outputs the asset pass removes',
  'media_derivative_jobs.source_path': 'a copy of the storage_path of its asset',
  'media_image_understanding_artifacts.request': 'a copy of the path of its asset',
  'media_image_understanding_artifacts.result': 'a copy of the path of its asset',
  'media_upload_chunks.storage_path': 'no code writes the table',
  'media_upload_sessions.completed_url': 'no code writes the table',
  'moderation_actions.metadata': 'a copy of the path on the post_media row',
  'moderation_reports.image_url': 'evidence for a report that stays',
  'notifications.action_url': 'a link inside the app',
  'notifications.image_url': 'a picture of somebody else',
  'place_image_reports.image_url': 'the address of the picture that was reported',
  'post_media.stamp_overlay': 'artwork from the stamp catalogue',
  'rent_buddy_bookings.rab_market_offer_terms': 'a copy of the offer',
  'roam_group_uploads.path': 'a copy of the storage_path of its asset',
  'roam_outing_media.asset_path': 'a copy of the storage_path of its asset',
  'telegraph_report_evidence.context': 'evidence for a report that somebody filed; the file stays for it, also if its message goes, unless it has a media record (ownFolders.ts)',
  'telegraph_report_evidence.media_url_snapshot': 'evidence for a report that somebody filed; the file stays for it, also if its message goes, unless it has a media record (ownFolders.ts)',
  'trips.cover_url': 'the trip stays, and whether its cover goes is decision 5',
};
export const REVIEWED_FILE_COLUMNS: Readonly<Record<string, string>> = { ...SINGLE,
  ...Object.fromEntries(GROUPS.flatMap(([reason, columns]) => columns.trim().split(/\s+/).map(column => [column, reason]))) };

const DRAWN = 'a picture the app drew of an event, a trip or a place (generated-visuals)', STAMP = 'artwork from the stamp catalogue', ELSEWHERE = 'a link to another site';
/** The same for rows without any link to an account (D6), as far as the name of a column
 * says that it holds a file or an address: why it keeps no file of somebody who leaves.
 * Their jsonb columns were not all read. The one whose files stay is the copy of a
 * reported post or message, moderation_report_captures.snapshot (ownFolders.ts). A recap of
 * somebody else (live_place_recap_snapshots.payload) names pictures as well. Those go: only
 * its maker can read it, and the relay does not open the pictures of others there. */
export const UNLINKED_FILE_COLUMNS: Readonly<Record<string, string>> = {
  'account_deletion_files_unconfirmed.path': 'the list of this deletion itself',
  'compass_intent_modes.icon': 'a sign in the app',
  'discovery_place_photos.photo_url': 'a picture of a place from a map provider',
  'entry_requirements.official_source_url': ELSEWHERE, 'external_place_references.provider_url': ELSEWHERE, 'message_link_previews.url': ELSEWHERE,
  ...Object.fromEntries(['card_path', 'hero_path', 'share_path', 'source_image_url', 'source_url', 'storage_path', 'thumbnail_path'].map(column => [`generated_visuals.${column}`, DRAWN])),
  'media_caption_translation_artifacts.storage_path': 'goes with the media record', 'media_dubbing_artifacts.storage_path': 'goes with the media record',
  'media_generation_jobs.storage_path': 'a picture this person asked for, which is theirs',
  'post_media_moderation_ledger.storage_path': 'what was decided about a file, which holds without the file',
  ...Object.fromEntries(['stamp_artwork_versions.hero_path', 'stamp_artwork_versions.public_url', 'stamp_artwork_versions.storage_path', 'stamp_artwork_versions.thumbnail_path', 'stamp_artwork_versions.thumbnail_url',
    'stamp_collections.icon_url', 'stamp_definitions.icon_url', 'stamp_definitions.universal_artwork_url', 'stamp_generation_queue.cleanup_error_paths'].map(column => [column, STAMP])),
  'story_purge_queue.media_url': 'a story file that waits for its removal', 'story_purge_queue.storage_path': 'a story file that waits for its removal',
  'telegraph_forward_media_jobs.storage_paths': 'copies for a message on its way, in the folder of whoever forwards it',
};
