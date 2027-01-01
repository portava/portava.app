#!/usr/bin/env node
// make-catalog-check.mjs : print verify-target-catalog.sql.
//
//   LOCAL_DB_URL=postgresql://postgres@127.0.0.1:<port>/<database> node make-catalog-check.mjs > verify-target-catalog.sql
//
// The database must hold every committed migration, as artifacts/api-server/scripts/local-db/up.sh
// builds it, and nothing else may have run on it: a test that takes a migration back and installs it
// again can leave another text of the same object. The expected values are read from it with the same query that the check runs on a
// target. Run it again when a migration changes one of the objects below, and move THROUGH then.
// src/test/db/targetCatalogCheck.db.test.ts runs the committed file on the migrated chain in CI,
// so a changed object that is not recorded here fails there by name. It also runs this script and
// compares, so a change here without a new file fails too.
import { readFileSync } from 'node:fs';
import { trySql } from './local-database.mjs';

/** The last migration in the database that the committed file was made from. */
const THROUGH = '4505';

// kind, object, roadmap rows, the last migration that changed what is compared. Kinds:
//   function  body, arguments with names and defaults, rights, search path, owner, form and grants; another function of the same name is a fault
//   relation  owner, form, row security, grants, policies, a view's definition and every trigger with its function
//   trigger   one of those triggers, named here so that its line says which migration set it
//   index, column, constraint  only the one that is named
// These are the objects that the rows name. walk() below adds what they use, with the rows of the users.
const SCOPE = [
  ['function', 'public.save_passport_stamp_style(uuid, uuid, jsonb, integer)', '40, 393', '4463'],
  ['relation', 'public.passport_stamp_styles', '40, 393', '4465'],
  ['constraint', 'public.passport_stamp_styles.passport_stamp_styles_user_stamp_id_fkey', '40, 393', '4463'],
  ['constraint', 'public.passport_stamp_styles.stamp_style_shape', '40, 393', '4464'],
  ['index', 'public.rank_events_behavior_observations_idx', '393', '4493'],
  ['function', 'public.rebuild_place_momentum_canonical(timestamp with time zone)', '393', '4494'],
  ['index', 'public.rank_events_discovery_item_served_idx', '393', '4495'],
  ['function', 'public.discovery_trend_place_context_canonical()', '393', '4496'],
  ['function', 'public.discovery_trend_windows_v2_canonical(timestamp with time zone, text)', '393', '4496'],
  ['function', 'public.rab_decide_booking_change(uuid, uuid, uuid, text, text, jsonb)', '393', '4492'],
  ['function', 'public.rab_change_refusal(public.rent_buddy_bookings, text, jsonb, timestamp with time zone)', '393', '4492'],
  ['function', 'public.rab_raise_booking_change(uuid, uuid, text, jsonb, text)', '393', '4467'],
  ['function', 'public.rab_suggest_booking_changes(uuid, uuid, uuid, uuid, integer, jsonb, text)', '393', '4467'],
  ['index', 'public.rab_local_booking_no_overlap', '393', '4468'],
  // 4468 is only right beside these four, and its guard refuses without them.
  ['constraint', 'public.rent_buddy_bookings.rab_active_positive_duration', '393', '4200'],
  ['constraint', 'public.rent_buddy_bookings.rab_active_booking_no_overlap', '393', '4202'],
  ['constraint', 'public.rent_buddy_bookings.rab_mixed_booking_no_overlap', '393', '4202'],
  ['constraint', 'public.rent_buddy_bookings.rab_exact_booking_no_overlap', '393', '4202'],
  ['function', 'public.friend_pair_blocked()', '393', '4469'],
  ['function', 'public.friend_pair_parted()', '393', '4469'],
  ['function', 'public.interaction_pause_kept()', '393', '4469'],
  ['trigger', 'public.user_friendships.friend_pair_parted', '393', '4469'],
  ['trigger', 'public.user_interaction_cooldowns.interaction_pause_kept', '393', '4469'],
  ['function', 'public.friend_request_decide(uuid, uuid, text, uuid, text, timestamp with time zone)', '393', '4469'],
  ['index', 'public.friend_requests_one_per_direction', '393', '4469'],
  ['trigger', 'public.user_friendships.friend_pair_joined', '393', '4469'],
  ['function', 'public.friend_pair_joined()', '393', '4469'],
  ['function', 'public.approved_place_ended(uuid, uuid, timestamp with time zone)', '393', '4470'],
  ['function', 'public.seat_approved_guest(uuid, uuid, timestamp with time zone, uuid)', '393', '4470'],
  ['function', 'public.queue_approved_guest(uuid, uuid, timestamp with time zone, uuid)', '393', '4470'],
  ['function', 'public.leave_event(uuid, uuid, boolean)', '393', '4470'],
  ['function', 'public.trip_members_link_still_open()', '393', '4470'],
  ['trigger', 'public.trip_members.trip_members_open_link_guard', '393', '4470'],
  ['function', 'public.count_event_share_link_use(uuid)', '393', '4470'],
  ['function', 'public.claim_invite_link_slot_for_user(uuid, uuid)', '393', '4470'],
  ['function', 'public.confirm_meetup_time(uuid, uuid, timestamp with time zone, timestamp with time zone)', '393', '4470'],
  ['index', 'public.meetup_time_options_one_confirmed', '393', '4470'],
  ['function', 'public.trip_kernel_execute(jsonb)', '393', '4474'],
  ['function', 'public.rab_set_public_rating(uuid)', '393', '4472'],
  ['function', 'public.rab_refresh_review_release(uuid)', '393', '4472'],
  ['function', 'public.rab_release_due_reviews()', '393', '4472'],
  ['function', 'public.trip_legacy_role_change(uuid, uuid, uuid, text, jsonb)', '393', '4473'],
  ['function', 'public.trip_members_place_still_open()', '393', '4473'],
  ['trigger', 'public.trip_members.trip_members_place_guard', '393', '4473'],
  ['function', 'public.trip_plan_item_audience_decided(uuid, uuid, uuid[], text)', '393', '4474'],
  ['function', 'public.guard_memory_tag_approval()', '393', '4475'],
  ['function', 'public.highlight_create_execute(jsonb)', '393', '4475'],
  ['function', 'public.highlight_kernel_execute(jsonb)', '393', '4475'],
  ['function', 'public.insert_trip_memory_once(jsonb)', '393', '4475'],
  ['function', 'public.memory_graph_kernel_execute(jsonb)', '393', '4475'],
  ['function', 'public.memory_import_batches_step(uuid, uuid, integer, integer)', '393', '4475'],
  ['function', 'public.memory_kernel_execute(jsonb)', '393', '4475'],
  ['function', 'public.telegraph_add_coordination_step(uuid, uuid, uuid, text, text, integer)', '393', '4476'],
  ['function', 'public.telegraph_form_group(uuid, uuid, text, uuid[], timestamp with time zone, jsonb)', '393', '4476'],
  ['function', 'public.telegraph_forward_once(uuid, uuid, uuid, text, text, text, text, text, text, text)', '393', '4476'],
  ['function', 'public.telegraph_group_host_left()', '393', '4476'],
  ['function', 'public.telegraph_group_hosts_erased()', '393', '4476'],
  ['function', 'public.telegraph_keep_group_host(uuid)', '393', '4476'],
  ['function', 'public.telegraph_media_forward_facts(uuid, uuid, uuid)', '393', '4476'],
  ['function', 'public.telegraph_prepare_media_forward(uuid, uuid, uuid, uuid, uuid, integer, jsonb)', '393', '4476'],
  ['function', 'public.telegraph_finish_media_forward(uuid, text, text, text, text, text)', '393', '4476'],
  ['trigger', 'public.message_thread_members.telegraph_group_host_left', '393', '4476'],
  ['trigger', 'public.message_thread_members.telegraph_group_host_erased', '393', '4476'],
  ['column', 'public.message_threads.formation_request_id', '393', '4476'],
  ['index', 'public.message_threads_one_formation', '393', '4476'],
  ['function', 'public.layover_session_start(uuid, jsonb, jsonb)', '393', '4477'],
  ['function', 'public.layover_plan_stop_write(uuid, uuid, jsonb, integer)', '393', '4477'],
  ['function', 'public.layover_disruption_record(uuid, uuid, uuid, jsonb)', '393', '4477'],
  ['function', 'public.layover_safe_return_link_next(jsonb)', '393', '4477'],
  ['function', 'public.layover_safe_return_link_guard()', '393', '4477'],
  ['constraint', 'public.layover_safe_return_links.layover_safe_return_links_pkey', '393', '4477'],
  ['index', 'public.layover_safe_return_links_layover_idx', '393', '4477'],
  ['function', 'public.layover_crew_create(uuid, uuid, text, text, text, text, integer, timestamp with time zone)', '393', '4478'],
  ['function', 'public.layover_crew_join(uuid, uuid, uuid, text)', '393', '4478'],
  ['function', 'public.circle_meeting_point_decide(text, text, uuid, uuid, timestamp with time zone, jsonb)', '393', '4479'],
  ['function', 'public.follow_pair_not_blocked()', '393', '4479'],
  ['function', 'public.locate_session_alone()', '393', '4479'],
  ['trigger', 'public.user_follows.user_follows_not_across_block', '393', '4479'],
  ['trigger', 'public.locate_friends_sessions.locate_session_alone', '393', '4479'],
  ['index', 'public.circle_meeting_points_one_active', '393', '4479'],
  ['index', 'public.trust_restrictions_one_active', '393', '4479'],
  ['function', 'public.meetup_invites_open_meetup()', '393', '4480'],
  ['function', 'public.trip_plan_items_shared_source_once()', '393', '4480'],
  ['trigger', 'public.meetup_invites.meetup_invites_open_meetup', '393', '4480'],
  ['trigger', 'public.trip_plan_items.trip_plan_items_shared_source_once', '393', '4480'],
  ['index', 'public.trip_plan_items_source_uniq', '393', '4480'],
  ['function', 'public.guard_composer_media_asset_write()', '393', '4481'],
  ['function', 'public.guard_postcard_canonical_asset()', '393', '4481'],
  ['function', 'public.memory_item_source_ready()', '393', '4475'],
  ['function', 'public.postcard_canonical_lifecycle_ready()', '393', '4481'],
  ['function', 'public.retire_withdrawn_postcard_assets()', '393', '4481'],
  ['function', 'public.shared_moment_still_open()', '393', '4481'],
  ['function', 'public.withdraw_postcard_media(uuid, uuid, uuid, text, timestamp with time zone, text, uuid)', '393', '4481'],
  ['trigger', 'public.shared_moment_memberships.shared_moment_memberships_open_guard', '393', '4481'],
  ['trigger', 'public.shared_moment_contributions.shared_moment_contributions_open_guard', '393', '4481'],
  ['constraint', 'public.rent_buddy_city_restrictions.rent_buddy_city_restrictions_key_nnd', '393', '4482'],
  ['function', 'public.rb_accumulate_booking_tip_once(uuid, uuid, numeric, text, text)', '393', '4483'],
  ['column', 'public.rent_buddy_tips.applied_operations', '393', '4483'],
  ['function', 'public.answer_intel_claim(uuid, uuid, text, text, timestamp with time zone)', '393', '4484'],
  ['function', 'public.copy_profile_visibility(uuid)', '393', '4484'],
  ['function', 'public.create_event_passport_share(uuid, uuid, text, timestamp with time zone, uuid, timestamp with time zone)', '393', '4484'],
  ['function', 'public.replace_stamp_showcase(uuid, uuid[], timestamp with time zone, timestamp with time zone)', '393', '4484'],
  ['function', 'public.settle_push_token(uuid, text, timestamp with time zone, boolean)', '393', '4484'],
  ['function', 'public.stop_event_passport_share(uuid, uuid)', '393', '4484'],
  ['function', 'public.rab_decide_application(uuid, jsonb, jsonb)', '147, 393', '4485'],
  ['function', 'public.trip_removal_like_leaving()', '393', '4486'],
  ['trigger', 'public.trip_members.trip_removal_like_leaving', '393', '4486'],
  ['trigger', 'public.trip_members.trip_removal_like_leaving_status', '393', '4486'],
  ['function', 'public.reconcile_invite_link_slots(integer)', '393', '4487'],
  ['function', 'public.trip_place_snapshot(uuid, uuid, bigint, uuid[], uuid)', '393', '4488'],
  ['function', 'public.layover_disruption_move(uuid, uuid, uuid, jsonb, jsonb, jsonb)', '393', '4490'],
  ['function', 'public.note_location_off()', '393', '4501'],
  ['trigger', 'public.user_location_state.note_location_off', '393', '4501'],
  ['column', 'public.user_location_state.location_off_at', '393', '4501'],
  ['column', 'public.user_location_state.position_asked_at', '393', '4501'],
  ['function', 'public.store_discovery_osm_tiles(jsonb)', '393', '4466'],
  ['relation', 'public.discovery_osm_catalog', '393', '4466'],
  ['index', 'public.discovery_osm_catalog_age', '393', '4466'],
  ['function', 'public.guard_safe_return_cancellation()', '393', '4505'],
  ['trigger', 'public.safe_return_sessions.safe_return_cancel_before_deadline', '393', '4505'],
  ['function', 'public.reviewed_trail_options(uuid, uuid, uuid, uuid, bigint)', '98', '4340'],
  ['function', 'public.reviewed_trail_option_bookings(uuid, uuid, uuid, uuid, bigint)', '98', '4342'],
  ['function', 'public.trail_review_binding_matches(uuid, jsonb, jsonb)', '129', '4349'],
  ['function', 'public.trail_request_current(public.trail_itinerary_requests, bigint)', '129', '4349'],
  ['function', 'public.open_trail_itinerary(uuid, uuid, uuid, jsonb)', '129', '4349'],
  ['function', 'public.rab_review_effect_eligible(public.rent_buddy_reviews)', '147', '4380'],
  ['function', 'public.rab_claim_review_effects(uuid)', '147', '4380'],
  ['function', 'public.rab_settle_review_effect(uuid, text, text)', '147', '4380'],
  ['function', 'public.rab_review_effect_due(uuid)', '147', '4380'],
  ['function', 'public.rab_review_effects_backlog()', '147', '4380'],
  ['function', 'public.rab_review_credit_guard()', '147', '4380'],
  ['function', 'public.rab_passport_service_reviews(uuid)', '147', '4382'],
  ['function', 'public.roam_recovery_action(uuid, text, jsonb)', '166', '4351'],
  ['function', 'public.roam_delivery_step(text, uuid, uuid, text)', '166', '4350'],
  ['function', 'public.roam_unscoped_delivery_step(text, uuid, uuid, text)', '166', '4390'],
  ['function', 'public.roam_inbox_delivery(text, uuid, uuid)', '166', '4390'],
  ['function', 'public.roam_coordinate(uuid, uuid, text, jsonb)', '169', '4391'],
  ['function', 'public.roam_trip_action(uuid, uuid, text, jsonb)', '169', '4391'],
  ['function', 'public.roam_fence_delegation(uuid)', '169', '4363'],
  ['function', 'public.roam_forget_member_consent(uuid, uuid)', '169', '4363'],
  ['function', 'public.trail_mixed_register(uuid, uuid, uuid, jsonb)', '169', '4429'],
  ['function', 'public.trail_retire_unsubmitted(public.trail_mixed_recoveries, jsonb)', '169', '4429'],
  ['function', 'public.roam_trip_panel(uuid, uuid)', '169', '4430'],
  ['function', 'public.trail_dispatch_digest(public.trail_mixed_recoveries, text, jsonb, jsonb)', '169', '4431'],
  ['function', 'public.rab_retire_coordinator_holds()', '169', '4433'],
  ['function', 'public.rab_retire_cancelled_holds()', '169', '4433'],
  ['function', 'public.rab_expire_standalone_hold()', '169', '4433'],
  ['function', 'public.roam_end_unsubmitted(uuid, text)', '169', '4434'],
  ['function', 'public.roam_core_claim(uuid, uuid)', '169', '4434'],
  ['function', 'public.roam_core_enqueue(uuid, uuid, jsonb)', '169', '4434'],
  ['function', 'public.roam_host_invites(uuid, uuid, jsonb)', '169', '4434'],
  ['function', 'public.roam_end_removed_permission()', '169', '4434'],
  ['function', 'public.roam_refuse_late_submission()', '169', '4434'],
  ['function', 'public.roam_close_expired_review()', '169', '4434'],
  ['function', 'public.roam_review_changed_hosts()', '169', '4434'],
  ['function', 'public.compass_note_visible(uuid, text, text)', '195', '4345'],
  ['function', 'public.discovery_note_visible(uuid, text, text, text, uuid)', '200', '4297'],
  ['function', 'public.discovery_community_write_guard()', '200', '4355'],
  ['function', 'public.discovery_exclusion_write()', '200', '4355'],
  ['function', 'public.discovery_save_community_place(uuid, uuid)', '200', '4355'],
  ['function', 'public.rank_events_record_outcome_receipt()', '200', '3420'],
  ['relation', 'public.trail_itinerary_requests', '98, 129', '4269'],
  ['relation', 'public.trip_group_review_requests', '98', '4267'],
  ['relation', 'public.trip_group_review_responses', '98', '4267'],
  ['relation', 'public.event_trips_group_reviews', '98', '4266'],
  ['relation', 'public.event_menu_source_terms', '98', '4288'],
  ['relation', 'public.discovery_menu_visits', '98, 99', '4265'],
  ['relation', 'public.trip_opportunity_place_reviews', '99', '4335'],
  ['relation', 'public.trip_opportunity_place_access', '99', '4319'],
  ['relation', 'public.trip_command_receipts', '129', 'a file before 4044'],
  ['relation', 'public.trip_events', '129', 'a file before 4044'],
  ['relation', 'public.rab_review_effects', '147', '4380'],
  ['relation', 'public.trust_events', '147', 'a file before 4044'],
  ['trigger', 'public.trust_events.trust_events_rab_review_credit_guard', '147', '4380'],
  ['index', 'public.trust_events_rab_review_once', '147', '4380'],
  ['index', 'public.rab_review_effects_due', '147', '4380'],
  ['relation', 'public.roam_inbox_receipts', '166', '4241'],
  ['relation', 'public.roam_delivery_jobs', '166', '4236'],
  ['relation', 'public.roam_trip_links', '169', '4251'],
  ['relation', 'public.roam_delegations', '169', '4240'],
  ['relation', 'public.roam_approval_restarts', '169', '4430'],
  ['relation', 'public.roam_core_jobs', '169', '4434'],
  ['relation', 'public.roam_trip_coordinators', '169', '4434'],
  ['relation', 'public.roam_coord_operations', '169', '4434'],
  ['column', 'public.roam_core_jobs.enqueued_at', '169', '4434'],
  ['column', 'public.roam_core_jobs.unsent_reason', '169', '4434'],
  ['trigger', 'public.roam_occurrences.roam_review_changed_hosts', '169', '4434'],
  ['trigger', 'public.trip_members.roam_revoke_member', '169', '4343'],
  ['trigger', 'public.rab_source_contracts.rab_retire_coordinator_holds', '169', '4433'],
  ['trigger', 'public.rent_buddy_bookings.rab_retire_cancelled_holds', '169', '4433'],
  ['trigger', 'public.rent_buddy_bookings.rab_expire_standalone_hold', '169', '4433'],
  ['relation', 'public.compass_served_recommendations', '195', '4399'],
  ['column', 'public.compass_served_recommendations.first_visible_at', '195', '4302'],
  ['column', 'public.compass_served_recommendations.revoked_at', '195', '2997'],
  ['relation', 'public.discovery_places', '200', '4399'],
  ['relation', 'public.discovery_place_saves', '200', '4399'],
  ['relation', 'public.rank_events', '200', '4399'],
  ['relation', 'public.rank_event_outcome_receipts', '200', '3420'],
  ['relation', 'public.profiles', '200', '4399'],
  ['relation', 'public.blocks', '200', '4469'],
  ['relation', 'public.user_mutes', '200', '4399'],
  ['trigger', 'public.rank_events.discovery_community_rank_write', '200', '4355'],
  ['trigger', 'public.rank_events.rank_events_outcome_receipt', '200', '3420'],
  ['trigger', 'public.discovery_place_saves.discovery_community_bookmark_write', '200', '4355'],
  ['trigger', 'public.blocks.discovery_block_write', '200', '4355'],
  ['trigger', 'public.user_mutes.discovery_mute_write', '200', '4355'],
];

// Constraints that a migration takes away where a database has them. No committed file ever makes one, so a replay
// cannot show that it is gone, and this list has to be written by hand. (A retired trigger needs no line: every trigger
// of a table in the scope is compared.)
const RETIRED = [
  ['constraint', 'public.rent_buddy_bookings.rb_accepted_slot_overlap', '393', '4468'],
];

// Updates that not every local database runs (scripts/local-db/KNOWN_UNREPLAYABLE.json), and what each adds to a table that is
// compared: [extension, table, trigger, its function]. The database here cannot show that, so withExtension() makes it from the
// text of the update, and the check expects it only where the extension is.
const NOT_REPLAYED = {
  // PostgreSQL 17 runs it and 16 does not. This script prints the same on both.
  '2490_destructive_privilege_boundary.sql': [],
  // The local servers have no pgvector. The rest of it is tables, a view and functions of its own, which no object here uses.
  '3982_media_visual_index.sql': [['vector', 'public.media_assets', 'media_visual_index_source_changed', 'public.media_visual_index_source_changed']],
};

// Bodies that earlier migrations left in the same functions, oldest first. When a target still
// has one of them, the check says which. Read from a replay that recorded every CREATE OR REPLACE.
const EARLIER = [
  ['public.rab_decide_booking_change(uuid, uuid, uuid, text, text, jsonb)', '4467', '2cc16ca70152a4a1ac0d1651c1838b3b33281dd6feb3087c21453e6a93092bfa'],
  ['public.rab_change_refusal(public.rent_buddy_bookings, text, jsonb, timestamp with time zone)', '4467', '2ee3157df96ecac132faf6f474ecd4ad45fe57cd2961b4ca31135d8cfc8c146f'],
  ['public.trail_request_current(public.trail_itinerary_requests, bigint)', '4269', '252b888f6f9c915f4f119542f3092dc1491673a9e628ed8b569a12d975403929'],
  ['public.trail_request_current(public.trail_itinerary_requests, bigint)', '4275', '8e5d45f35f5dd227a8c4a930bd4c68479491441679152bda6691056e61dcff9e'],
  ['public.open_trail_itinerary(uuid, uuid, uuid, jsonb)', '4269', '2ee3c2902455088f0332111ff3c9ae2b6faa80d45fa0822c2324ee0edbd50c5f'],
  ['public.open_trail_itinerary(uuid, uuid, uuid, jsonb)', '4275', '7a79477df4187c710a7767d186858119b578f0fe3e57700781c844143e3e29f7'],
  ['public.rab_passport_service_reviews(uuid)', '4210', '2cbe0258622955a9b0fe27f6168b79ed78d8083cfa8a1846c30d37da5dbb62f1'],
  ['public.roam_recovery_action(uuid, text, jsonb)', '4236', 'c21d087bfec225951f4c24077813d5e59bc368a8f8375ca8f712c5067a8ae470'],
  ['public.roam_delivery_step(text, uuid, uuid, text)', '4236', '04549f65333decd6113ba1ce543ad240d4c8145310ce733db2fa16b40969e1fb'],
  ['public.roam_delivery_step(text, uuid, uuid, text)', '4241', '03cf7be6949fbb25e89ac69732af3b374eaa2261bf9df9cbb2972bacebb37807'],
  ['public.roam_unscoped_delivery_step(text, uuid, uuid, text)', '4241', '04549f65333decd6113ba1ce543ad240d4c8145310ce733db2fa16b40969e1fb'],
  ['public.roam_unscoped_delivery_step(text, uuid, uuid, text)', '4350', '4b5830fa15414482cfd481e716cffb34fa9aa9ad84883135d87c59f842a97c31'],
  ['public.roam_inbox_delivery(text, uuid, uuid)', '4241', 'abf6ff5083dfb6c7fd641c3350f6a5bb42ee6f12d94c100f220eb5846e50ff12'],
  ['public.roam_inbox_delivery(text, uuid, uuid)', '4350', '3a5d144a43b8a42700ad45ed604f769d60e88d9a9f627341961e554033ecaeae'],
  ['public.roam_coordinate(uuid, uuid, text, jsonb)', '4240', '13048e2f19b202ebf3b1ab1e374e158d58031b43c2eccb511faf464bd1e62907'],
  ['public.roam_coordinate(uuid, uuid, text, jsonb)', '4245', '82bc79bc9accf4f4145f203730e5e36e4cc4f881754f12f4461cf8183ef23f54'],
  ['public.roam_coordinate(uuid, uuid, text, jsonb)', '4323', '06971ea894c434ae6991b7971012656b61e6203feb2622dc1f991b750f0eb253'],
  ['public.roam_coordinate(uuid, uuid, text, jsonb)', '4330', '16c2d8eb8ed7586c3673ea7845f0fb9061fe2e79dfed2f93da5e2447739a99bf'],
  ['public.roam_coordinate(uuid, uuid, text, jsonb)', '4334', '401ab5da1d7cd4a25397719bc8c5f7ba3bea56935fa2b21af268e6e3c13159a6'],
  ['public.roam_coordinate(uuid, uuid, text, jsonb)', '4343', '5038da42b5e54c684a0642fa5bd4f0f6b31b7c8ea854fe11e507d195a6ff454b'],
  ['public.roam_coordinate(uuid, uuid, text, jsonb)', '4363', 'ffd887545be42fde12cdb080e1be282a636f5e57a353119f7c725cf2929af512'],
  ['public.roam_trip_action(uuid, uuid, text, jsonb)', '4235', 'd05b9bd17326e5c850ebf4ef74b1e67b8370d5ee47efb69b1e25a594594da0e1'],
  ['public.roam_trip_action(uuid, uuid, text, jsonb)', '4245', 'fe4cd82e9ef13aba0f80e34c6d0af1208414a6406a9a53708471bccc92988200'],
  ['public.roam_trip_action(uuid, uuid, text, jsonb)', '4256', 'ac63a7174e9506ad87529c62791682c361d7aa6bf39588d123c4d7c0d15f403f'],
  ['public.roam_trip_action(uuid, uuid, text, jsonb)', '4330', 'cd7274bdea72096022ebbf8d73cf91715a0bfe56be85627fe47eeaf4c7427a30'],
  ['public.roam_trip_action(uuid, uuid, text, jsonb)', '4334', 'e2932cc8a8f8a1707cd6019702a38f7d8b18fa61e29d4771150bea52780c8469'],
  ['public.roam_trip_action(uuid, uuid, text, jsonb)', '4363', '16079361e5d0829e7d7c409adfff47a822ca2711c716a07847e0fce01099738c'],
  ['public.roam_forget_member_consent(uuid, uuid)', '4343', '893f7d36cac6c98b5c8323e0e95cc52c1ab8f3a8498e9e6e5c86608d9eb5181e'],
  ['public.trail_mixed_register(uuid, uuid, uuid, jsonb)', '4283', '4555824edc60448f1c46e211412ea0e3793aa453d32e8e95a9556f080da91268'],
  ['public.trail_retire_unsubmitted(public.trail_mixed_recoveries, jsonb)', '4369', 'e6e625c812bf62f6f763cee5927cc8d942aff4a0a4ed35b5079ed01220bcf91a'],
  ['public.trail_retire_unsubmitted(public.trail_mixed_recoveries, jsonb)', '4391', '633ac8ba637e75fd0324f5b6956a122b83caa73ad7851cf0a4506cbaf9739cf6'],
  ['public.roam_trip_panel(uuid, uuid)', '4235', '75cd05c95f7f8cbdcce307ae5918b24d32dfa925ac014a90ea9ec30905d2434f'],
  ['public.roam_trip_panel(uuid, uuid)', '4330', '798da9ba69e455ce317de0875317a892c57576d1f01eb150f843b8eacbc2c310'],
  ['public.roam_trip_panel(uuid, uuid)', '4343', '89a796570f4b7a68728582ad2b1afbb267612f8b742dd309e7a2d1f423c0aed5'],
  ['public.trail_dispatch_digest(public.trail_mixed_recoveries, text, jsonb, jsonb)', '4333', '3b96ca3ba92797a08f0ab2992049385fed060aceb2622b52df0676c100270502'],
  ['public.roam_core_claim(uuid, uuid)', '4244', '0d48d99a57f39abccbf09236275a97a0f17ee0ec0e9e575ba909c7c00a15d3db'],
  ['public.roam_core_claim(uuid, uuid)', '4283', '41789455662f55695c4788bfa666aec624d284208ca8efac5bd571db0ea929df'],
  ['public.roam_core_enqueue(uuid, uuid, jsonb)', '4244', 'b06ba0bbd107ae6043d8757f1ac4259cb3ffe579488e22671423ab47b5e4dd53'],
  ['public.roam_host_invites(uuid, uuid, jsonb)', '4248', 'd020f59502dfd3e1a4b406db1495f93c8a3206d1a4005c2815f0d917a320a647'],
  ['public.roam_host_invites(uuid, uuid, jsonb)', '4391', '8025807065a2b238273d0b5a95aa10eff517e0c37fde6457bc81830270c5e27c'],
  ['public.compass_note_visible(uuid, text, text)', '4302', 'b918b2dc07fbdd7fde8bc597904327336825ddba600ac9b0b793b0d362b20c3d'],
];

// Schemas of the platform. The local ones are stand-ins, so the walk stops there.
const PLATFORM = ['information_schema', 'auth', 'storage', 'realtime', 'cron', 'extensions', 'vault', 'net', 'graphql', 'graphql_public', 'pgbouncer', 'supabase_functions', 'supabase_migrations'];

const FACTS = String.raw`role(oid, name) AS (
  SELECT 0::oid, 'PUBLIC'::text UNION ALL SELECT oid, rolname::text FROM pg_roles
), fn AS (
  SELECT p.*, format('%s.%s(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)) AS key
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE format('%s.%s', n.nspname, p.proname) IN (SELECT split_part(s.key, '(', 1) FROM scope s WHERE s.kind = 'function')
), rel AS (
  SELECT c.*, s.kind, s.key FROM scope s JOIN pg_class c ON c.oid = to_regclass(s.key) WHERE s.kind = 'relation'
), trig AS (
  SELECT t.tgrelid, t.tgname, format('%s with function %s, %s', pg_get_triggerdef(t.oid),
    encode(sha256(convert_to(concat_ws('|', l.lanname, p.prosecdef,
      CASE WHEN NOT p.prosecdef AND p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('prevent_collection_items_truncate', 'prevent_collections_truncate',
          'prevent_default_collection_delete', 'set_updated_at', 'sync_buddy_verification_status')
        AND p.proconfig = ARRAY['search_path=public, pg_temp'] THEN NULL ELSE p.proconfig END,
      pg_get_userbyid(p.proowner), p.prosrc), 'UTF8')), 'hex'),
    CASE t.tgenabled WHEN 'O' THEN 'enabled' WHEN 'D' THEN 'disabled' ELSE 'enabled as ' || t.tgenabled::text END) AS value
  FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid JOIN pg_language l ON l.oid = p.prolang WHERE NOT t.tgisinternal
), acl(kind, key, fact, value) AS (
  SELECT 'function', f.key, 'grant to ' || r.name, string_agg(x.privilege_type || CASE WHEN x.is_grantable THEN '*' ELSE '' END, ',' ORDER BY x.privilege_type)
  FROM fn f, LATERAL aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) x JOIN role r ON r.oid = x.grantee WHERE x.grantee <> f.proowner GROUP BY 2, 3
  UNION ALL
  SELECT c.kind, c.key, 'grant to ' || r.name, string_agg(x.privilege_type || CASE WHEN x.is_grantable THEN '*' ELSE '' END, ',' ORDER BY x.privilege_type)
  FROM rel c, LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x JOIN role r ON r.oid = x.grantee
  WHERE x.grantee <> c.relowner AND x.privilege_type <> 'MAINTAIN' GROUP BY 1, 2, 3
  UNION ALL
  SELECT c.kind, c.key, 'column grant to ' || r.name, string_agg(format('%s.%s', a.attname, x.privilege_type) || CASE WHEN x.is_grantable THEN '*' ELSE '' END, ',' ORDER BY a.attname, x.privilege_type)
  FROM rel c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attacl IS NOT NULL, LATERAL aclexplode(a.attacl) x JOIN role r ON r.oid = x.grantee
  WHERE x.grantee <> c.relowner GROUP BY 1, 2, 3
), found(kind, key, fact, value) AS MATERIALIZED (
  SELECT 'function', key, 'body', encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM fn
  UNION ALL SELECT 'function', key, 'security', CASE WHEN prosecdef THEN 'SECURITY DEFINER' ELSE 'SECURITY INVOKER' END FROM fn
  UNION ALL SELECT 'function', key, 'search_path', coalesce((SELECT substr(c, 13) FROM unnest(proconfig) c WHERE c LIKE 'search\_path=%'), 'not set') FROM fn
  UNION ALL SELECT 'function', key, 'other settings', string_agg(c, '; ' ORDER BY c) FROM fn, unnest(proconfig) c WHERE c NOT LIKE 'search\_path=%' GROUP BY key
  UNION ALL SELECT 'function', key, 'owner', pg_get_userbyid(proowner)::text FROM fn
  UNION ALL SELECT 'function', key, 'form', format('(%s) %s %s%s returns %s', pg_get_function_arguments(oid), (SELECT lanname FROM pg_language l WHERE l.oid = prolang), CASE provolatile WHEN 'i' THEN 'immutable' WHEN 's' THEN 'stable' ELSE 'volatile' END, CASE WHEN proisstrict THEN ' strict' ELSE '' END, pg_get_function_result(oid)) FROM fn
  UNION ALL SELECT kind, key, fact, value FROM acl
  UNION ALL SELECT kind, key, 'owner', pg_get_userbyid(relowner)::text FROM rel
  UNION ALL SELECT kind, key, 'form', CASE relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'partitioned table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' ELSE relkind::text END || coalesce(' with ' || array_to_string(reloptions, ', '), '') FROM rel
  UNION ALL SELECT kind, key, 'definition', encode(sha256(convert_to(pg_get_viewdef(oid), 'UTF8')), 'hex') FROM rel WHERE relkind IN ('v', 'm')
  UNION ALL SELECT kind, key, 'row security', CASE WHEN relrowsecurity THEN 'on' ELSE 'off' END || CASE WHEN relforcerowsecurity THEN ', forced' ELSE '' END FROM rel WHERE relkind IN ('r', 'p')
  UNION ALL SELECT c.kind, c.key, 'policy ' || p.polname, format('%s for %s to %s using (%s) check (%s)', CASE WHEN p.polpermissive THEN 'permissive' ELSE 'restrictive' END,
      CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE 'all' END,
      (SELECT string_agg(r.name, ',' ORDER BY r.name) FROM unnest(p.polroles) x JOIN role r ON r.oid = x), coalesce(pg_get_expr(p.polqual, p.polrelid), ''), coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''))
    FROM rel c JOIN pg_policy p ON p.polrelid = c.oid
  UNION ALL SELECT c.kind, c.key, 'rule ' || r.rulename, format('%s, %s', regexp_replace(pg_get_ruledef(r.oid), '\s+', ' ', 'g'), CASE r.ev_enabled WHEN 'O' THEN 'enabled' WHEN 'D' THEN 'disabled' ELSE 'enabled as ' || r.ev_enabled::text END)
    FROM rel c JOIN pg_rewrite r ON r.ev_class = c.oid WHERE r.rulename <> '_RETURN'
  UNION ALL SELECT c.kind, c.key, 'trigger ' || t.tgname, t.value
    FROM rel c JOIN trig t ON t.tgrelid = c.oid WHERE NOT EXISTS (SELECT FROM scope s WHERE s.kind = 'trigger' AND s.key = format('%s.%s', c.key, t.tgname))
  UNION ALL SELECT s.kind, s.key, 'trigger', t.value
    FROM scope s JOIN trig t ON t.tgrelid = to_regclass(regexp_replace(s.key, '\.[^.]+$', '')) AND t.tgname = split_part(s.key, '.', 3) WHERE s.kind = 'trigger'
  UNION ALL SELECT s.kind, s.key, 'index', format('%s, %s', pg_get_indexdef(i.indexrelid), CASE WHEN i.indisvalid AND i.indisready THEN 'valid' ELSE 'not valid' END)
    FROM scope s JOIN pg_index i ON i.indexrelid = to_regclass(s.key) WHERE s.kind = 'index'
  UNION ALL SELECT s.kind, s.key, 'column', format('%s%s%s', format_type(a.atttypid, a.atttypmod), CASE WHEN a.attnotnull THEN ' not null' ELSE '' END, coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), ''))
    FROM scope s JOIN pg_attribute a ON a.attrelid = to_regclass(regexp_replace(s.key, '\.[^.]+$', '')) AND a.attname = split_part(s.key, '.', 3) AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE s.kind = 'column'
  UNION ALL SELECT s.kind, s.key, 'constraint', format('%s, %s', regexp_replace(pg_get_constraintdef(k.oid), '\s+', ' ', 'g'), CASE WHEN k.convalidated THEN 'valid' ELSE 'not valid' END)
    FROM scope s JOIN pg_constraint k ON k.conrelid = to_regclass(regexp_replace(s.key, '\.[^.]+$', '')) AND k.conname = split_part(s.key, '.', 3) WHERE s.kind = 'constraint'
)`;

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const values = (rows) => rows.map((r) => `  (${r.map(q).join(',')})`).join(',\n');
/** The answer to one query. `first` may change the database: the transaction is rolled back, and it is read only without it. */
function readJson(query, first = '') {
  const begin = first ? `BEGIN;\nSET LOCAL lock_timeout = '10s';\nSET LOCAL client_min_messages = warning;\n${first}` : 'BEGIN TRANSACTION READ ONLY;';
  const read = trySql(`${begin}\nSET LOCAL search_path = pg_catalog;\n${query};\nROLLBACK;`);
  if (!read.ok) throw new Error(read.text);
  return JSON.parse(read.text);
}

/**
 * SCOPE and everything that it uses, directly or through another function: each function that a body,
 * a view or a policy calls, and each table and view that one reads or writes. Bodies are text to
 * PostgreSQL, so the names are looked up in the text. That can find an object too many (all functions
 * of one name, a column named like a table), but it misses a name only if a body puts it together
 * while it runs. What a trigger function of a table uses is not followed, unless SCOPE names it.
 */
function walk() {
  const objects = readJson(String.raw`WITH own AS (
  SELECT oid, nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> ALL ('{${PLATFORM.join(',')}}')
)
SELECT json_agg(o ORDER BY o.key COLLATE "C") FROM (
  SELECT 'function' AS kind, format('%s.%s(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)) AS key, p.prosrc AS text
  FROM pg_proc p JOIN own n ON n.oid = p.pronamespace
  WHERE NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'relation', format('%s.%s', n.nspname, c.relname), concat_ws(' ', CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid) END,
    (SELECT string_agg(concat_ws(' ', pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)), ' ' ORDER BY polname) FROM pg_policy WHERE polrelid = c.oid))
  FROM pg_class c JOIN own n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p', 'v', 'm')
) o`);
  const names = { function: new Map(), relation: new Map() }, byKey = new Map();
  const add = (map, name, o) => map.set(name, [...(map.get(name) ?? []), o]);
  for (const o of objects) {
    const name = o.key.split('(')[0];
    byKey.set(o.key, o);
    add(names[o.kind], name, o);
    add(names[o.kind], name.split('.')[1], o);
  }
  const uses = (o) => {
    // Comments go, strings stay: a string can be a statement that the body runs.
    const text = o.text.replace(/'(?:[^']|'')*'|--.*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === "'" ? m : ' ')).replaceAll('"', '');
    const local = new Set([...text.matchAll(/\b(\w+)\s+AS\s+(?:(?:NOT\s+)?MATERIALIZED\s+)?\(/gi)].map((m) => m[1]));
    const found = [...text.matchAll(/\b(\w+(?:\.\w+)?)\s*\(/g)].flatMap((m) => names.function.get(m[1]) ?? []);
    for (const m of text.matchAll(/\b\w+\.\w+\b/g)) found.push(...(names.relation.get(m[0]) ?? []));
    for (const m of text.matchAll(/\bINSERT\s+INTO\s+(\w+)\b(?!\s*\.)/gi)) found.push(...(names.relation.get(m[1]) ?? [])); // also with a column list, which reads like a call
    for (const m of text.matchAll(/(?:\b(?:FROM|JOIN|INTO|UPDATE|USING|ONLY|TABLE)\s|,)\s*(\w+)\b(?!\s*[.(])/gi)) if (!local.has(m[1])) found.push(...(names.relation.get(m[1]) ?? []));
    return new Set(found);
  };
  const reached = new Map(SCOPE.map(([kind, key, rows, setBy]) => [`${kind} ${key}`, { kind, key, named: rows, rows: new Set(rows.split(', ')), note: `last set by ${setBy}` }]));
  const queue = SCOPE.map(([, key]) => key).filter((key) => byKey.has(key));
  for (const key of queue) {
    const { kind } = byKey.get(key), from = reached.get(`${kind} ${key}`);
    for (const o of uses(byKey.get(key))) {
      const id = `${o.kind} ${o.key}`, to = reached.get(id) ?? { kind: o.kind, key: o.key, rows: new Set(), note: `used by ${key.split('(')[0]}` };
      const before = to.rows.size;
      for (const row of from.rows) to.rows.add(row);
      reached.set(id, to);
      if (to.rows.size > before) queue.push(o.key);
    }
  }
  return [...reached.values()].map((o) => [o.kind, o.key, o.named ?? [...o.rows].sort((a, b) => a - b).join(', '), o.note]);
}

const all = walk();
const scope = `scope(kind, key, rows, note) AS (VALUES\n${values(all)}\n)`;
const readFacts = (first) => readJson(`WITH ${scope}, ${FACTS}
SELECT json_agg(json_build_array(kind, key, fact, value) ORDER BY kind COLLATE "C", key COLLATE "C", fact COLLATE "C") FROM found`, first);

/**
 * The facts of every target, and those of a target with an extension: [extension, kind, key, fact, value]. The function and the
 * trigger are made here from the text of the update and read with the query of the check. A database that ran the update gives
 * the same two lists, and an error if it holds another trigger than that text makes.
 */
function withExtension() {
  const api = new URL('../../../artifacts/api-server/', import.meta.url), text = (path) => readFileSync(new URL(path, api), 'utf8');
  for (const file of Object.keys(JSON.parse(text('scripts/local-db/KNOWN_UNREPLAYABLE.json')).files))
    if (!(file in NOT_REPLAYED)) throw new Error(`${file} is not replayed everywhere. Write in NOT_REPLAYED what it adds to a table that is compared`);
  const made = Object.entries(NOT_REPLAYED).flatMap(([file, list]) => list.map(([extension, table, trigger, fn]) => {
    const statements = [`^CREATE FUNCTION ${fn}\\(\\)\\s[^]*?^\\$function\\$;$`, `^CREATE TRIGGER ${trigger}\\s[^;]*\\sON ${table}\\s[^;]*;$`].map((find) => new RegExp(find, 'm').exec(text(`src/migrations/${file}`))?.[0]);
    if (statements.includes(undefined)) throw new Error(`${file}: the text of ${trigger} or of its function is not where it was`);
    return { extension, drop: `DROP FUNCTION IF EXISTS ${fn}() CASCADE;`, make: statements.join('\n') };
  }));
  const only = (list, other) => { const has = new Set(other.map((row) => JSON.stringify(row))); return list.filter((row) => !has.has(JSON.stringify(row))); };
  const drop = made.map((m) => m.drop).join('\n'), always = readFacts(drop);
  const added = made.map((m) => {
    const there = readFacts(`${drop}\n${m.make}`);
    if (only(always, there).length || there.length !== always.length + 1) throw new Error(`with ${m.extension} more changes than one fact`);
    return [m.extension, ...only(there, always)[0]];
  });
  const strange = only(only(readFacts(), always), added.map(([, ...row]) => row));
  if (strange.length) throw new Error(`this database does not have what the update makes: ${strange.join('; ')}`);
  return [always, added];
}
const [facts, extensionFacts] = withExtension();
const seen = new Set(facts.map(([kind, key]) => `${kind} ${key}`));
const wanted = new Set(all.map(([kind, key]) => `${kind} ${key}`));
const absent = [...wanted].filter((o) => !seen.has(o)), extra = [...seen].filter((o) => !wanted.has(o));
if (absent.length || extra.length || new Set(SCOPE.map(([kind, key]) => `${kind} ${key}`)).size !== SCOPE.length) throw new Error(`the list does not match this database. Not there: ${absent.join('; ') || 'none'}. Not listed: ${extra.join('; ') || 'none'}`);
for (const [key, , sha] of EARLIER) if (!facts.some(([, k, fact, value]) => k === key && fact === 'body' && value !== sha)) throw new Error(`an earlier body is not one: ${key}`);

process.stdout.write(`-- verify-target-catalog.sql: read-only comparison of the functions, tables and views that
-- roadmap rows 98, 99, 129, 147, 166, 169, 195, 200 and 393 name, and of everything that those use,
-- with the committed migrations.
-- GENERATED by make-catalog-check.mjs. Do not edit the values by hand.
--
--   psql "$TARGET_URL" -X -v ON_ERROR_STOP=1 -f verify-target-catalog.sql
--
-- The expected values come from a disposable local PostgreSQL database. The local harness
-- artifacts/api-server/scripts/local-db/up.sh replayed the baseline and the available migrations
-- through ${THROUGH}. The comparison matched on PostgreSQL 16 and 17. This includes the
-- 4469 interaction pause and the 4470 approval, seating, waitlist and departure functions.
--
-- One expected value was NOT read from such a replay. 3982_media_visual_index.sql needs the extension
-- vector, which the local servers do not have. It adds one trigger to a table that is compared:
-- media_visual_index_source_changed on public.media_assets. The generator made that trigger and its
-- function from the text of 3982, in a transaction that it rolled back, and read the value there.
-- The extension or its embeddings table requires this trigger. A target with neither has one fact
-- less. mediaVisualGenerationSql.test.ts runs the whole of 3982 with the extension, in PGlite, and
-- compares the value.
--
-- They describe a target that has all of these migrations. Run verify-target.sql first: it reads
-- the receipts. On a target that is not that far, this check names what is missing, and for a
-- function that still has an earlier body, which migration left that body.
--
-- Compared are the objects that the rows name, each function that one of them, its view text or its
-- policies call, directly or through another function, and each table and view that these read or
-- write. "used by" in a line names the object that led there.
--
-- It compares body digest, argument names and defaults, result, SECURITY DEFINER or INVOKER,
-- search_path, owner and grants of each function, and owner, row security, grants, policies, rules
-- and every trigger of each table. A trigger is compared with its state and a digest of its function.
-- The five named invoker functions also accept the exact fixed path public, pg_temp in place
-- of the inherited path. All other settings, bodies, owners and security modes remain checked.
-- On vector targets, require the precise enabled 3982 trigger and function. This catalogue
-- check is independent of the separate ledger check for 3982.
-- The check opens a READ ONLY transaction, reads system catalogs only, creates nothing and rolls
-- back. It prints no row contents. Any role that may use the public schema can run it.
--
-- Deliberately NOT compared:
--   what a trigger function in turn calls, reads or writes, unless a row names that function
--   columns, defaults, constraints, indexes, sequences and types, and functions that only these
--     call, except the columns, constraints and indexes that a row names
--   the platform's schemas (auth, storage, realtime, cron and others) and extensions; the local
--     ones are stand-ins. It checks for vector and the embeddings table
--   the tables, the view and the other functions of 3982, which none of these objects uses
--   rights on a schema, default privileges and the attributes of a role
--   rows, feature flags and receipts; verify-target.sql reads receipts and flags
--   the PostgreSQL 17 privilege MAINTAIN, which PostgreSQL 16 does not have
-- PostgreSQL keeps the brackets of a trigger's condition as it first read them. In a database that was
-- restored from a dump, rab_package_retires_offers therefore differs, by brackets only.
-- An object whose name a function puts together while it runs cannot be found, and would be missing.
--
-- Output: one STOP line per difference, then one RESULT line. psql exits 0 for OK, and 3 for STOP
-- or an SQL error. Without a RESULT line the check did not run.
\\set QUIET on
\\set ON_ERROR_STOP on
\\pset pager off
\\pset format unaligned
\\pset fieldsep ' | '
\\pset tuples_only on
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '2s';
SET LOCAL search_path = pg_catalog;
WITH ${scope}, with_extension(extension, kind, key, fact, value) AS (VALUES
${values(extensionFacts)}
), expected(kind, key, fact, value) AS (VALUES
${values(facts)}
UNION ALL SELECT w.kind, w.key, w.fact, w.value FROM with_extension w
  WHERE EXISTS (SELECT FROM pg_extension x WHERE x.extname = w.extension)
     OR (w.extension = 'vector' AND EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                  WHERE n.nspname = 'public' AND c.relname = 'media_visual_embeddings'))
), earlier(key, left_by, sha256) AS (VALUES
${values(EARLIER)}
), retired(kind, key, rows, note) AS (VALUES
${values(RETIRED.map(([kind, key, rows, by]) => [kind, key, rows, `${by} retires it`]))}
), ${FACTS}, present AS (SELECT DISTINCT kind, key FROM found
), report(object, item, detail) AS (
  SELECT '', 'the transaction is not read only', 'nothing was changed, but run this file as it is' WHERE current_setting('transaction_read_only') <> 'on'
  UNION ALL
  SELECT s.key, s.kind || ' missing', format('%s (row %s): %s', s.key, s.rows, s.note)
  FROM scope s WHERE NOT EXISTS (SELECT FROM present p WHERE (p.kind, p.key) = (s.kind, s.key))
  UNION ALL
  SELECT r.key, 'retired ' || r.kind || ' still present', format('%s (row %s): %s', r.key, r.rows, r.note)
  FROM retired r JOIN pg_constraint k ON k.conrelid = to_regclass(regexp_replace(r.key, '\\.[^.]+$', '')) AND k.conname = split_part(r.key, '.', 3) WHERE r.kind = 'constraint'
  UNION ALL
  SELECT p.key, 'unexpected function of the same name', p.key
  FROM present p WHERE NOT EXISTS (SELECT FROM scope s WHERE (s.kind, s.key) = (p.kind, p.key))
  UNION ALL
  SELECT s.key, CASE WHEN f.fact IS NULL THEN e.fact || ' missing' WHEN e.fact IS NULL THEN 'unexpected ' || f.fact ELSE e.fact || ' differs' END,
    format('%s (row %s): ', s.key, s.rows) || CASE
      WHEN f.fact IS NULL THEN 'expected ' || e.value WHEN e.fact IS NULL THEN 'found ' || f.value
      WHEN b.left_by IS NOT NULL THEN format('it still is the body that %s left; expected the one of %s', b.left_by, replace(s.note, 'last set by ', ''))
      ELSE format('expected %s, found %s', e.value, f.value) END
  FROM (SELECT * FROM expected) e FULL JOIN (SELECT * FROM found) f ON (f.kind, f.key, f.fact) = (e.kind, e.key, e.fact)
  JOIN scope s ON (s.kind, s.key) = (coalesce(e.kind, f.kind), coalesce(e.key, f.key))
  JOIN present p ON (p.kind, p.key) = (s.kind, s.key)
  LEFT JOIN earlier b ON b.key = s.key AND e.fact = 'body' AND b.sha256 = f.value
  WHERE e.value IS DISTINCT FROM f.value
), lines(seq, status, item, detail) AS (
  SELECT row_number() OVER (ORDER BY object COLLATE "C", item COLLATE "C"), 'STOP', item, detail FROM report
  UNION ALL
  SELECT 1000000, 'RESULT', set_config('crosswalk.result', CASE WHEN count(*) > 0 THEN 'STOP' ELSE 'OK' END, true),
    format('%s differences; %s facts of %s objects compared; %s, PostgreSQL %s, as %s', count(*), (SELECT count(*) FROM expected), (SELECT count(*) FROM scope), current_database(), current_setting('server_version'), current_user) FROM report
)
SELECT status, item, detail FROM lines ORDER BY seq;
SELECT current_setting('crosswalk.result') = 'STOP' AS stop \\gset
ROLLBACK;
\\if :stop
DO $stop$ BEGIN RAISE EXCEPTION 'verify-target-catalog: the result is STOP. Explain every STOP line above first.'; END $stop$;
\\endif
`);
