/**
 * RLS disposition manifest — every `public`-schema table must carry exactly
 * one entry. No default, no inherited silence: a table with no entry here is
 * a bug in this file, not a table that's fine to leave unclassified.
 *
 * Model (RECONCILIATION-PACKET.md §5.4, "ruling 8"):
 *
 *   RLS_REQUIRED         RLS enabled AND >= 1 policy.
 *   DENY_ALL_BY_DESIGN   RLS enabled AND 0 policies (service_role bypasses
 *                        RLS entirely, so this is a deliberate deny-all to
 *                        every other role). Requires a one-line reason.
 *   REVIEWED_EXEMPT      RLS NOT enabled, deliberately (e.g. a PostGIS
 *                        system catalog table like spatial_ref_sys, not
 *                        application data). Requires reason + reviewer + date.
 *   NEEDS_REVIEW         The baseline evidence for this table did not
 *                        resolve cleanly into one of the three classes
 *                        above. Never guessed into a class — flagged
 *                        instead. (Empty in this generation — see below.)
 *
 * SEEDED FROM THE BASELINE, NOT THE PACKET. §5.4's own class lists (A/B/C/D/E)
 * are known-stale: they predate migrations 2096 and 2107, so they still
 * classify compass_memories and the 12 internal-cache tables as RLS-off,
 * which the committed baseline (captured 2026-08-19, verified post
 * migrations 2096-2100/2107/2119 — see
 * artifacts/api-server/baseline/20260819_baseline_structure.sql) shows is no
 * longer true. This file is generated mechanically from that baseline via
 * src/scripts/parseBaselineSchema.ts, not copied from the packet's seed list.
 *
 * GENERATED 2026-08-19 from artifacts/api-server/baseline/20260819_baseline_structure.sql
 * (387 CREATE TABLE public.*, 387 matching ENABLE ROW LEVEL SECURITY, 737
 * CREATE POLICY ... ON public.* statements — every ENABLE target and every
 * policy target resolved to a known table; zero dropped/orphaned matches).
 * To regenerate after a new baseline capture, re-run the parser against the
 * new file and diff — do not hand-edit entries wholesale.
 *
 * RESULT: 327 RLS_REQUIRED, 60 DENY_ALL_BY_DESIGN, 0 REVIEWED_EXEMPT,
 * 0 NEEDS_REVIEW. Every one of the 387 tables in this baseline already has
 * RLS enabled — REVIEWED_EXEMPT is empty because nothing like
 * spatial_ref_sys (a PostGIS system catalog table) appears in this baseline
 * at all, not because the class was skipped. NEEDS_REVIEW is empty because
 * every table's evidence resolved unambiguously (RLS-enabled status and
 * policy count both matched a known table in every case — see the
 * generation counts above). If a future baseline capture ever produces a
 * non-tiny REVIEWED_EXEMPT or NEEDS_REVIEW set, or a table with RLS
 * disabled that isn't a deliberate, reviewed exemption, that is a signal
 * something is wrong — not a class to fill in and move past.
 *
 * Six DENY_ALL_BY_DESIGN entries below carry an extra citation: they were
 * flagged in docs/RECONCILIATION-PACKET.md §5.4's Class A list as
 * user-facing tables that "warrant an explicit reviewed disposition rather
 * than inherited silence" — that concern is carried forward here, not
 * dropped, even though this file's own classification is mechanical.
 *
 * Imported by src/test/rlsDispositions.test.ts, which re-parses the
 * committed baseline at test time and fails if any table there has no
 * entry here — the property this whole file exists to guarantee.
 */

export type RlsDispositionClass =
  | "RLS_REQUIRED"
  | "DENY_ALL_BY_DESIGN"
  | "REVIEWED_EXEMPT"
  | "NEEDS_REVIEW";

export interface RlsDisposition {
  class: RlsDispositionClass;
  /** Policy count observed in the baseline this entry was generated from. */
  policyCount: number;
  /** Required for DENY_ALL_BY_DESIGN and REVIEWED_EXEMPT. */
  reason?: string;
  /** Required for REVIEWED_EXEMPT. */
  reviewer?: string;
  /** Required for REVIEWED_EXEMPT — ISO date the exemption was recorded. */
  date?: string;
}

/**
 * FOLLOW-UPS — items this manifest surfaces but does not itself resolve.
 * Not enforced by rlsDispositions.test.ts's coverage/consistency checks
 * (those verify the manifest against the baseline; this is a to-do list for
 * a human, not a schema fact) — kept here specifically so it is not lost
 * inside a single DENY_ALL_BY_DESIGN reason string on one table and forgotten.
 *
 * These 6 tables are classified DENY_ALL_BY_DESIGN above because that is
 * mechanically what the baseline shows (RLS enabled, 0 policies) — they were
 * ALREADY deny-all before this file was generated, and this file documents
 * that existing state rather than changing it. The open question is not
 * their classification; it's whether "deny-all" is actually SAFE for them,
 * which the baseline (a structure-only dump) cannot answer — that requires
 * checking the client code for a direct anon-key read path.
 */
export const FOLLOW_UPS: ReadonlyArray<{ table: string; note: string }> = [
  { table: "devices", note: "user-facing deny-all — confirm no client reads directly with the anon key before assuming safe" },
  { table: "key_packages", note: "user-facing deny-all — confirm no client reads directly with the anon key before assuming safe" },
  { table: "comment_likes", note: "user-facing deny-all — confirm no client reads directly with the anon key before assuming safe" },
  { table: "post_reactions", note: "user-facing deny-all — confirm no client reads directly with the anon key before assuming safe" },
  { table: "post_shares", note: "user-facing deny-all — confirm no client reads directly with the anon key before assuming safe" },
  { table: "circle_invites", note: "user-facing deny-all — confirm no client reads directly with the anon key before assuming safe" },
];

// Keep each application table explicit. Neither a naming rule nor the
// state of the live database can classify a newly discovered table.
const postBaselineDeny = (migration: string, access: "service read" | "no service read") => ({
  class: "DENY_ALL_BY_DESIGN" as const,
  migration,
  policyCount: 0,
  reason: access === "service read"
    ? "Private server data. RLS denies ordinary roles. Only the service role among the three API roles has SELECT."
    : "Internal data. RLS denies ordinary roles and none of the three API roles has SELECT.",
});

/**
 * Explicit public tables created after the baseline. Each entry names its
 * creating migration. At recapture move those included in the new baseline
 * to RLS_DISPOSITIONS and compare their policy counts before removing them here.
 * Tests check provenance and class consistency. The inverse audit checks the
 * live RLS state independently.
 */
export const POST_BASELINE_RLS_DISPOSITIONS: Record<string, RlsDisposition & { migration: string }> = {
 "layover_route_dispatches": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, migration: "3908_layover_route_fanout.sql", reason: "Private shared event scan state; RLS enabled with no policies or client grants. Service SELECT only; guarded SECURITY DEFINER claim/settle RPCs maintain state. Personal session cursor is SET NULL on erasure; source-event deletion cascades." },
 "layover_route_work": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, migration: "3908_layover_route_fanout.sql", reason: "Private owned event/session lease checkpoints; RLS enabled with no policies or client grants. Service SELECT only; guarded RPCs require canonical rollout and current owner/revision/lease. Session/profile/event deletion cascades." },
 "layover_route_subjects": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, migration: "3895_layover_route_subject_index.sql", reason: "Private opaque route watches. No client grants/policies; service SELECT and lookup RPC only. Fixed-search-path source triggers atomically bind owned recommendations/stops; no direct mutation RPC. Profile/session/rec/stop deletion cascades; snapshot provenance survives compaction." },
 "layover_objective_intents": {"class": "DENY_ALL_BY_DESIGN", "policyCount": 0, "migration": "3899_layover_objective_evidence.sql", "reason": "RLS without policies; PUBLIC/anon/authenticated privileges revoked. Authenticated owner checked in route/service and DB owner trigger; service-role CRUD only. Private intent erased with session/profile."},
 "layover_objective_facts": {"class": "DENY_ALL_BY_DESIGN", "policyCount": 0, "migration": "3899_layover_objective_evidence.sql", "reason": "RLS without policies; PUBLIC/anon/authenticated privileges revoked. Admin-only immutable source publish and irreversible retract, service-role reads; no direct client access. Curator anonymized on profile erasure."},

 "layover_buddy_booking_links": { class: "RLS_REQUIRED", policyCount: 1, migration: "3894_layover_buddy_booking_links.sql", reason: "Service-role-only owner/session/booking binding. Direct client grants and RPC execution revoked; immutable identity and only-tightening bounds; deferred booking constraint refuses unbound or over-deadline specialist writes." },
 "layover_experience_plans": {"class": "DENY_ALL_BY_DESIGN", "policyCount": 0, "migration": "3898_layover_experience_plan_versions.sql", "reason": "RLS with no policies, all PUBLIC/anon/authenticated privileges revoked. Service-only RPC locks authenticated-owned session and current stops, checks exact snapshot/revision/lifecycle/contract, appends immutable outcome and atomically advances session state. No client contract input; profile/session erasure cascades."},
 "layover_compass_actions": {"class": "DENY_ALL_BY_DESIGN", "policyCount": 0, "migration": "3897_layover_compass_replan_actions.sql", "reason": "Owner-bound explicit Compass approvals and durable outcomes. RLS enabled, no policies; PUBLIC/anon/authenticated privileges revoked. Only service role can claim/complete; owner, session revision and snapshot are checked by the claim RPC. Terminal outcomes and approval scope are immutable; erasure cascades with session/profile."},
  "layover_safe_return_links": { class: "RLS_REQUIRED", policyCount: 1, migration: "3893_layover_safe_return_links.sql", reason: "Service-role-only certified Layover-to-Safe Return binding; client privileges revoked; database guards ownership, immutable identity, actual starts and bounded deadlines." },
  "layover_service_write_audit": { class: "RLS_REQUIRED", policyCount: 1, migration: "3890_layover_service_write_audit.sql", reason: "Atomic trigger-only service-write evidence. Clients have no privileges; service role SELECT only. Explicit expiry RPC deletes only expired records; account tombstoning scrubs actor/session identifiers." }, "layover_crew_plans": { class: "RLS_REQUIRED", policyCount: 1, migration: "3872_layover_crew_plans.sql", reason: "Service-role-only immutable crew-plan proposals. PUBLIC/anon/authenticated have no privileges; the sole policy is TO service_role. Routes enforce owned live session, crew membership and safety certification." }, "layover_crew_plan_branches": { class: "RLS_REQUIRED", policyCount: 1, migration: "3872_layover_crew_plans.sql", reason: "Service-role-only crew branch membership, times and stops. PUBLIC/anon/authenticated have no privileges; the sole policy is TO service_role. Rows are immutable and written atomically by layover_propose_crew_plan with membership and ownership guards." }, "layover_discovery_consents": { class: "RLS_REQUIRED", policyCount: 1, migration: "3875_layover_discovery_consents.sql", reason: "Service-role-only per-session pair consent. PUBLIC/anon/authenticated have no privileges; the sole policy is TO service_role. Routes authorize requester/target; schema guards ownership, expiry, blocks and immutable pair identity." }, "layover_recommendation_supersessions": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, migration: "3871_layover_recommendation_status_and_supersession.sql", reason: "Immutable recommendation decision history. RLS enabled with no policies; PUBLIC/anon/authenticated have no privileges. Service role has SELECT/INSERT/DELETE, UPDATE is refused by a trigger, and account erasure cascades through the owning session. Recommendation and snapshot references deliberately survive regeneration and compaction." },
  "intel_state_snapshot_versions": {
    class: "DENY_ALL_BY_DESIGN",
    policyCount: 0,
    migration: "2273_intel_replayable_projection.sql",
    reason:
      "I1 append-only projection history. RLS enabled, zero policies: service_role (bypasses RLS) holds INSERT+SELECT only; " +
      "anon and authenticated hold nothing (REVOKE ALL, no grant). Readers reach live state through intel_state_snapshots " +
      "via the server projection, never this table. UPDATE/DELETE refused by trigger AND by grant.",
  },
  "airport_curated_facts": {
    class: "DENY_ALL_BY_DESIGN",
    policyCount: 0,
    migration: "3874_airport_curation_provenance_ttl.sql",
    reason:
      "Layover 165 B2-CURATE: curated airport facts and their history. RLS enabled, zero policies: service_role (bypasses RLS) holds SELECT+INSERT+UPDATE " +
      "only (no DELETE/TRUNCATE: history is kept), anon/authenticated hold nothing. Written only through the admin curation routes; content immutable and " +
      "transitions guarded by trigger airport_curated_facts_guard; travellers read published facts only through the airport_profiles projection.",
  },
  "airport_time_band_calibrations": {
    class: "DENY_ALL_BY_DESIGN",
    policyCount: 0,
    migration: "3880_airport_time_band_calibration.sql",
    reason:
      "Layover 165 B2-CURATE: recalibrated time-of-day bands (counts and percentiles, no identifiers). RLS enabled, zero policies: service_role holds " +
      "SELECT+INSERT+UPDATE (no DELETE), usable only through airport_calibration_apply() (trigger airport_time_band_calibrations_guard); anon/authenticated " +
      "hold nothing. The engine reads the airport_profiles projection, never this table.",
  },

  // December 29 review against the 136-file chain and CI catalog.
  // 3982 needs vector and was checked against its SQL and hosted catalog.
  "account_deletion_files_unconfirmed": postBaselineDeny("4403_account_deletion_open_ends.sql", "service read"),
  "account_deletion_receipt_checks": postBaselineDeny("4403_account_deletion_open_ends.sql", "service read"),
  "account_table_ruling_now": postBaselineDeny("4420_account_table_rulings.sql", "no service read"),
  "account_table_ruling_numbers": postBaselineDeny("4420_account_table_rulings.sql", "no service read"),
  "account_table_ruling_opened_columns": postBaselineDeny("4420_account_table_rulings.sql", "no service read"),
  "airport_fact_observations": { class: "RLS_REQUIRED", policyCount: 1, migration: "2860_layover_airport_truth_and_events.sql" },
  "area_momentum": { class: "RLS_REQUIRED", policyCount: 4, migration: "3476_discovery_trend_v2_store.sql" },
  "availability_audience_policies": postBaselineDeny("3652_availability_signal_contract.sql", "service read"),
  "availability_windows": { class: "RLS_REQUIRED", policyCount: 2, migration: "2260_availability_windows.sql" },
  "ban_return_checks": postBaselineDeny("4422_returning_after_ban.sql", "service read"),
  "ban_return_matches": postBaselineDeny("4422_returning_after_ban.sql", "service read"),
  "ban_return_signs": postBaselineDeny("4422_returning_after_ban.sql", "service read"),
  "canonical_events": { class: "RLS_REQUIRED", policyCount: 2, migration: "2120_canonical_events.sql" },
  "compass_live_search_usage": postBaselineDeny("3704_compass_live_search_quota.sql", "service read"),
  "compass_search_signal_log": { class: "RLS_REQUIRED", policyCount: 1, migration: "3561_compass_search_signal_log.sql" },
  "composer_upload_intents": postBaselineDeny("4028_postcard_private_draft_publication.sql", "service read"),
  "content_trails": { class: "RLS_REQUIRED", policyCount: 7, migration: "2910_discovery_trails.sql" },
  "conversation_action_refs": { class: "RLS_REQUIRED", policyCount: 1, migration: "2811_telegraph_message_side_tables.sql" },
  "conversation_snapshots": { class: "RLS_REQUIRED", policyCount: 1, migration: "3998_telegraph_conversation_snapshots.sql" },
  "creator_attribution_scan_cursors": postBaselineDeny("3989_creator_attribution_scan_cursor.sql", "service read"),
  "creator_attributions": postBaselineDeny("2920_creator_attributions.sql", "service read"),
  "creator_booking_rate_editions": postBaselineDeny("4076_creator_booking_rate_publication.sql", "no service read"),
  "creator_earning_entries": postBaselineDeny("2921_creator_earning_entries.sql", "service read"),
  "creator_ledger_audit_events": postBaselineDeny("3387_creator_ledger_integrity_and_audit.sql", "service read"),
  "creator_pilot_invitations": postBaselineDeny("4085_creator_pilot_invitations.sql", "no service read"),
  "creator_pilot_reviews": postBaselineDeny("4091_creator_pilot_review_decisions.sql", "no service read"),
  "creator_rate_authorities": postBaselineDeny("4076_creator_booking_rate_publication.sql", "no service read"),
  "creator_rule_versions": postBaselineDeny("2920_creator_attributions.sql", "service read"),
  "discovery_admin_audit_events": { class: "RLS_REQUIRED", policyCount: 4, migration: "3486_trail_moderation_audit.sql" },
  "discovery_admin_audit_holds": postBaselineDeny("4048_discovery_history_retention.sql", "no service read"),
  "discovery_admin_replay_receipts": postBaselineDeny("4053_trail_audit_minimization.sql", "no service read"),
  "discovery_booking_referral_approvals": postBaselineDeny("4072_booking_referral_provenance.sql", "no service read"),
  "discovery_booking_referral_attributions": postBaselineDeny("4072_booking_referral_provenance.sql", "no service read"),
  "discovery_booking_referral_links": postBaselineDeny("4072_booking_referral_provenance.sql", "no service read"),
  "discovery_booking_referral_taps": postBaselineDeny("4072_booking_referral_provenance.sql", "no service read"),
  "discovery_daily_trend_counts": postBaselineDeny("4048_discovery_history_retention.sql", "service read"),
  "discovery_daily_trend_days": postBaselineDeny("4048_discovery_history_retention.sql", "no service read"),
  "discovery_menu_visits": postBaselineDeny("4265_shadow_discovery_catalog.sql", "service read"),
  "discovery_place_photos": { class: "RLS_REQUIRED", policyCount: 4, migration: "2095_discovery_place_photos.sql" },
  "discovery_trail_open_history": postBaselineDeny("4055_trail_open_consent.sql", "no service read"),
  "discovery_trail_open_preferences": postBaselineDeny("4055_trail_open_consent.sql", "no service read"),
  "eta_coordination_grants": postBaselineDeny("3652_availability_signal_contract.sql", "service read"),
  "event_menu_community_assignments": postBaselineDeny("4461_event_community_assignment.sql", "service read"),
  "event_menu_contexts": postBaselineDeny("4260_event_menu_owner_read.sql", "service read"),
  "event_menu_evidence_actors": postBaselineDeny("4263_event_menu_legacy_evidence.sql", "service read"),
  "event_menu_history_grants": postBaselineDeny("4260_event_menu_owner_read.sql", "service read"),
  "event_menu_legacy_actions": postBaselineDeny("4263_event_menu_legacy_evidence.sql", "service read"),
  "event_menu_legacy_responses": postBaselineDeny("4263_event_menu_legacy_evidence.sql", "service read"),
  "event_menu_private_hides": postBaselineDeny("4263_event_menu_legacy_evidence.sql", "service read"),
  "event_menu_publications": postBaselineDeny("4261_event_menu_publication.sql", "service read"),
  "event_menu_route_terms": postBaselineDeny("4260_event_menu_owner_read.sql", "service read"),
  "event_menu_source_terms": postBaselineDeny("4260_event_menu_owner_read.sql", "service read"),
  "event_passport_shares": { class: "RLS_REQUIRED", policyCount: 2, migration: "2294_event_passport_shares.sql" },
  "event_trips_group_reviews": postBaselineDeny("4266_trips_shadow_proposal.sql", "service read"),
  "event_trips_shadow_proposals": postBaselineDeny("4266_trips_shadow_proposal.sql", "service read"),
  "freshness_policies": { class: "RLS_REQUIRED", policyCount: 2, migration: "2122_freshness_policies.sql" },
  "hidden_gem_contributions": { class: "RLS_REQUIRED", policyCount: 2, migration: "2252_hidden_gem_contributions.sql" },
  "highlight_projection_policies": { class: "RLS_REQUIRED", policyCount: 4, migration: "2721_highlight_projection_policies.sql" },
  "highlight_resurfacing_preferences": { class: "RLS_REQUIRED", policyCount: 4, migration: "2720_highlight_resurfacing_preferences.sql" },
  "highlight_revocation_log": postBaselineDeny("2724_highlight_revocation_log.sql", "service read"),
  "highlight_sources": { class: "RLS_REQUIRED", policyCount: 3, migration: "2722_highlight_sources.sql" },
  "identity_copies_unconfirmed": postBaselineDeny("4402_account_deletion_owner_rules.sql", "service read"),
  "identity_redaction_requests": postBaselineDeny("4403_account_deletion_open_ends.sql", "service read"),
  "input_assistance_telemetry_events": postBaselineDeny("2950_input_assistance_telemetry_events.sql", "service read"),
  "input_memory_context_consent": postBaselineDeny("3782_input_memory_context_consent.sql", "service read"),
  "input_outcome_consent": postBaselineDeny("3780_input_outcome_learning.sql", "service read"),
  "input_outcome_counters": postBaselineDeny("3780_input_outcome_learning.sql", "service read"),
  "input_outcome_task_daily": postBaselineDeny("3783_input_outcome_task_aggregate.sql", "service read"),
  "input_selection_history": postBaselineDeny("2258_input_selection_history.sql", "service read"),
  "intel_attributions": postBaselineDeny("2277_intel_outcomes_attribution.sql", "service read"),
  "intel_claim_reviews": { class: "RLS_REQUIRED", policyCount: 1, migration: "2311_intel_claim_reviews.sql" },
  "intel_claims": postBaselineDeny("2130_intel_storage.sql", "service read"),
  "intel_confirmations": { class: "RLS_REQUIRED", policyCount: 1, migration: "2130_intel_storage.sql" },
  "intel_contribution_consent": { class: "RLS_REQUIRED", policyCount: 2, migration: "2172_intel_contribution_consent.sql" },
  "intel_contributor_pepper": postBaselineDeny("3002_intel_contribution_identity.sql", "no service read"),
  "intel_coverage_snapshots": postBaselineDeny("2181_intel_coverage_snapshots.sql", "service read"),
  "intel_evidence": postBaselineDeny("2130_intel_storage.sql", "service read"),
  "intel_historical_patterns": postBaselineDeny("2279_intel_historical_patterns.sql", "service read"),
  "intel_live_promoted_scopes": { class: "RLS_REQUIRED", policyCount: 1, migration: "2179_intel_live_promoted_scopes.sql" },
  "intel_mission_candidates": postBaselineDeny("2167_intel_mission_candidates.sql", "service read"),
  "intel_observations": { class: "RLS_REQUIRED", policyCount: 1, migration: "2130_intel_storage.sql" },
  "intel_presence_verifications": { class: "RLS_REQUIRED", policyCount: 1, migration: "2276_intel_presence_verification.sql" },
  "intel_reward_ledger": postBaselineDeny("2170_intel_reward_ledger.sql", "service read"),
  "intel_scoped_trust": postBaselineDeny("2278_intel_scoped_trust.sql", "service read"),
  "intel_sensing_credentials": postBaselineDeny("2956_privacy_safe_sensing_credentials.sql", "service read"),
  "intel_sensing_device_eligibility": postBaselineDeny("2956_privacy_safe_sensing_credentials.sql", "service read"),
  "intel_state_snapshots": postBaselineDeny("2130_intel_storage.sql", "service read"),
  "layover_certified_computations": { class: "RLS_REQUIRED", policyCount: 1, migration: "2700_layover_certified_feasibility.sql" },
  "layover_checkpoints": postBaselineDeny("2992_layover_decision_record_and_operational_tables.sql", "service read"),
  "layover_constraints": postBaselineDeny("2992_layover_decision_record_and_operational_tables.sql", "service read"),
  "layover_crew_location_controls": { class: "RLS_REQUIRED", policyCount: 1, migration: "3996_layover_crew_location_grants.sql" },
  "layover_crew_location_grants": { class: "RLS_REQUIRED", policyCount: 1, migration: "3996_layover_crew_location_grants.sql" },
  "layover_crew_members": postBaselineDeny("2984_layover_crews.sql", "service read"),
  "layover_crews": postBaselineDeny("2984_layover_crews.sql", "service read"),
  "layover_event_pseudonymisation_dead_letters": postBaselineDeny("3622_layover_post_session_pseudonymisation.sql", "service read"),
  "layover_external_events": postBaselineDeny("2860_layover_airport_truth_and_events.sql", "service read"),
  "layover_outcomes": postBaselineDeny("2992_layover_decision_record_and_operational_tables.sql", "service read"),
  "layover_place_dwell": { class: "RLS_REQUIRED", policyCount: 4, migration: "3466_layover_place_dwell.sql" },
  "layover_presence": postBaselineDeny("3900_layover_presence.sql", "service read"),
  "layover_return_plans": postBaselineDeny("2992_layover_decision_record_and_operational_tables.sql", "service read"),
  "layover_time_budgets": postBaselineDeny("2992_layover_decision_record_and_operational_tables.sql", "service read"),
  "locate_friends_audit": postBaselineDeny("2219_locate_friends_sessions.sql", "service read"),
  "locate_friends_members": postBaselineDeny("2219_locate_friends_sessions.sql", "service read"),
  "locate_friends_positions": postBaselineDeny("2219_locate_friends_sessions.sql", "service read"),
  "locate_friends_sessions": postBaselineDeny("2219_locate_friends_sessions.sql", "service read"),
  "map_navigation_contributions": { class: "RLS_REQUIRED", policyCount: 1, migration: "4008_map_private_controls.sql" },
  "map_personal_protected_places": { class: "RLS_REQUIRED", policyCount: 2, migration: "4008_map_private_controls.sql" },
  "map_telemetry_disabled_discards": postBaselineDeny("2964_map_telemetry_disabled_discards.sql", "service read"),
  "map_telemetry_drops": postBaselineDeny("2202_map_telemetry.sql", "service read"),
  "map_telemetry_events": postBaselineDeny("2202_map_telemetry.sql", "service read"),
  "media_asset_lifecycle_events": { class: "RLS_REQUIRED", policyCount: 1, migration: "2952_media_asset_deletion_lifecycle.sql" },
  "media_caption_asr_config": postBaselineDeny("3983_media_caption_manifest.sql", "service read"),
  "media_caption_asr_consents": postBaselineDeny("3983_media_caption_manifest.sql", "service read"),
  "media_caption_asr_epochs": postBaselineDeny("3983_media_caption_manifest.sql", "service read"),
  "media_caption_manifests": postBaselineDeny("3983_media_caption_manifest.sql", "service read"),
  "media_caption_translation_artifacts": { class: "RLS_REQUIRED", policyCount: 1, migration: "3995_media_caption_translation_retained_outputs.sql" },
  "media_caption_translation_config": postBaselineDeny("3987_media_caption_translation.sql", "service read"),
  "media_caption_translation_consents": postBaselineDeny("3987_media_caption_translation.sql", "service read"),
  "media_caption_translation_epochs": postBaselineDeny("3987_media_caption_translation.sql", "service read"),
  "media_derivative_job_events": postBaselineDeny("3980_media_derivative_jobs.sql", "service read"),
  "media_derivative_jobs": postBaselineDeny("3980_media_derivative_jobs.sql", "service read"),
  "media_dubbing_artifacts": postBaselineDeny("3986_media_synthetic_dubbing.sql", "service read"),
  "media_dubbing_consents": postBaselineDeny("3986_media_synthetic_dubbing.sql", "service read"),
  "media_dubbing_epochs": postBaselineDeny("3986_media_synthetic_dubbing.sql", "service read"),
  "media_event_erasure_fences": postBaselineDeny("4031_media_event_erasure_and_retention.sql", "service read"),
  "media_generation_jobs": postBaselineDeny("4025_higgsfield_generation_jobs.sql", "service read"),
  "media_image_understanding_artifacts": postBaselineDeny("3981_media_image_understanding_artifacts.sql", "service read"),
  "media_image_understanding_consents": postBaselineDeny("3981_media_image_understanding_artifacts.sql", "service read"),
  "media_intent_signals": { class: "RLS_REQUIRED", policyCount: 1, migration: "2256_media_intent_signals.sql" },
  "media_processing_attempts": { class: "RLS_REQUIRED", policyCount: 1, migration: "2951_media_processing_lifecycle.sql" },
  "media_upload_chunks": postBaselineDeny("4001_media_upload_store_codified.sql", "service read"),
  "media_upload_sessions": postBaselineDeny("4001_media_upload_store_codified.sql", "service read"),
  "media_view_request_optins": postBaselineDeny("2257_media_view_requests.sql", "service read"),
  "media_view_requests": postBaselineDeny("2257_media_view_requests.sql", "service read"),
  "media_visual_embeddings": { class: "RLS_REQUIRED", policyCount: 1, migration: "3982_media_visual_index.sql" },
  "media_visual_index_consents": { class: "RLS_REQUIRED", policyCount: 1, migration: "3982_media_visual_index.sql" },
  "media_visual_index_tombstones": { class: "RLS_REQUIRED", policyCount: 1, migration: "3982_media_visual_index.sql" },
  "memory_command_audit": postBaselineDeny("2710_memory_command_kernel_tables.sql", "service read"),
  "memory_command_receipts": postBaselineDeny("2710_memory_command_kernel_tables.sql", "service read"),
  "memory_corrections": postBaselineDeny("3673_memory_corrections.sql", "service read"),
  "memory_deletion_dead_letters": postBaselineDeny("3670_memory_deletion_dead_letters.sql", "service read"),
  "memory_derivative_registry": postBaselineDeny("2730_memory_derivative_registry.sql", "service read"),
  "memory_domain_events": { class: "RLS_REQUIRED", policyCount: 2, migration: "2710_memory_command_kernel_tables.sql" },
  "memory_episodes": postBaselineDeny("2320_memory_episode_provenance_spine.sql", "service read"),
  "memory_event_outbox": postBaselineDeny("2710_memory_command_kernel_tables.sql", "service read"),
  "memory_events": postBaselineDeny("2183_memory_projection_contract.sql", "service read"),
  "memory_evidence": postBaselineDeny("2320_memory_episode_provenance_spine.sql", "service read"),
  "memory_feedback": postBaselineDeny("2183_memory_projection_contract.sql", "service read"),
  "memory_graph_shadow_daily": postBaselineDeny("3674_memory_graph_model.sql", "service read"),
  "memory_id_redirects": postBaselineDeny("3674_memory_graph_model.sql", "service read"),
  "memory_import_batch_items": postBaselineDeny("3992_memory_import_batches.sql", "no service read"),
  "memory_import_batches": postBaselineDeny("3992_memory_import_batches.sql", "no service read"),
  "memory_narrative_ai_consent": postBaselineDeny("3802_memory_narrative_ai_consent.sql", "service read"),
  "memory_policy": postBaselineDeny("2192_memory_provenance_policy.sql", "service read"),
  "memory_projections": postBaselineDeny("2183_memory_projection_contract.sql", "service read"),
  "memory_relations": { class: "RLS_REQUIRED", policyCount: 2, migration: "2994_memory_relations_and_outbox_consumer.sql" },
  "memory_resurfacing_policy_heads": postBaselineDeny("3993_owner_resurfacing_policy.sql", "service read"),
  "memory_resurfacing_preferences": postBaselineDeny("3671_memory_resurfacing_preferences.sql", "service read"),
  "memory_shared_experience_invitations": postBaselineDeny("3997_memory_visibility_policies_and_shared_experiences.sql", "service read"),
  "memory_shared_experiences": postBaselineDeny("3997_memory_visibility_policies_and_shared_experiences.sql", "service read"),
  "memory_snapshots": { class: "RLS_REQUIRED", policyCount: 1, migration: "3990_memory_snapshots.sql" },
  "memory_video_segment_operations": postBaselineDeny("3991_memory_video_segments.sql", "no service read"),
  "memory_video_segments": postBaselineDeny("3991_memory_video_segments.sql", "no service read"),
  "memory_visibility_policies": postBaselineDeny("3997_memory_visibility_policies_and_shared_experiences.sql", "service read"),
  "message_attachments": { class: "RLS_REQUIRED", policyCount: 1, migration: "2811_telegraph_message_side_tables.sql" },
  "message_content_capabilities": postBaselineDeny("3665_telegraph_forwarding_and_structured_schemas.sql", "service read"),
  "message_edits": { class: "RLS_REQUIRED", policyCount: 1, migration: "2811_telegraph_message_side_tables.sql" },
  "message_forwards": postBaselineDeny("3665_telegraph_forwarding_and_structured_schemas.sql", "service read"),
  "message_link_previews": postBaselineDeny("3825_telegraph_message_link_previews.sql", "service read"),
  "message_reactions": { class: "RLS_REQUIRED", policyCount: 1, migration: "2811_telegraph_message_side_tables.sql" },
  "moderation_report_captures": postBaselineDeny("3705_moderation_report_capture_and_action_link.sql", "service read"),
  "nearby_consents": postBaselineDeny("3652_availability_signal_contract.sql", "service read"),
  "nearby_proximity_observations": postBaselineDeny("3651_nearby_proximity_observation_budget.sql", "service read"),
  "notification_dispatch_pending": postBaselineDeny("4362_notification_atomic_delivery.sql", "service read"),
  "notification_dispatch_resolutions": postBaselineDeny("4387_notification_cutover.sql", "no service read"),
  "official_post_media_commands": postBaselineDeny("4010_official_post_media_registration.sql", "service read"),
  "passport_memory_sources": postBaselineDeny("4035_passport_memory_source_association.sql", "service read"),
  "passport_telemetry_events": { class: "RLS_REQUIRED", policyCount: 1, migration: "2287_passport_telemetry_events.sql" },
  "passport_travel_dna_prefs": { class: "RLS_REQUIRED", policyCount: 4, migration: "2261_passport_travel_dna_prefs.sql" },
  "payment_account_balances": postBaselineDeny("3822_payment_posting_and_balances.sql", "service read"),
  "payment_accounts": postBaselineDeny("3821_payment_ledger.sql", "service read"),
  "payment_balance_rules": postBaselineDeny("3822_payment_posting_and_balances.sql", "service read"),
  "payment_ledger_entries": postBaselineDeny("3821_payment_ledger.sql", "service read"),
  "payment_parties": postBaselineDeny("3821_payment_ledger.sql", "service read"),
  "payment_retention_settings": postBaselineDeny("3823_payment_attribution_and_scoped_reads.sql", "service read"),
  "payment_transactions": postBaselineDeny("3821_payment_ledger.sql", "service read"),
  "payment_webhook_events": postBaselineDeny("3931_rent_buddy_payments.sql", "service read"),
  "phone_verification_challenges": postBaselineDeny("2142_phone_verification.sql", "service read"),
  "place_cooccurrence": { class: "RLS_REQUIRED", policyCount: 4, migration: "3495_place_cooccurrence_trail_projection.sql" },
  "place_governance_actions": postBaselineDeny("4009_canonical_place_governance.sql", "service read"),
  "place_momentum": { class: "RLS_REQUIRED", policyCount: 4, migration: "2892_place_momentum.sql" },
  "post_destination_operations": postBaselineDeny("4007_post_reference_destinations.sql", "service read"),
  "post_destination_references": postBaselineDeny("4007_post_reference_destinations.sql", "service read"),
  "post_entity_mentions": postBaselineDeny("4375_post_entity_mentions.sql", "service read"),
  "postcard_shell_receipts": postBaselineDeny("4338_postcard_shell_receipts.sql", "no service read"),
  "protected_zones": postBaselineDeny("2217_protected_locations.sql", "service read"),
  "rab_accepted_segment_terms": postBaselineDeny("4314_rab_accepted_segment_allocation.sql", "service read"),
  "rab_action_receipts": postBaselineDeny("4202_rab_quote_consent.sql", "service read"),
  "rab_appointment_notices": postBaselineDeny("4202_rab_quote_consent.sql", "service read"),
  "rab_approach_grants": postBaselineDeny("4212_rab_approach.sql", "service read"),
  "rab_cash_reports": postBaselineDeny("4211_rab_segment_settlement.sql", "service read"),
  "rab_criteria_catalog": postBaselineDeny("4201_rab_scoped_inventory.sql", "service read"),
  "rab_ending_notices": postBaselineDeny("4406_rab_discreet_endings.sql", "service read"),
  "rab_experience_editions": postBaselineDeny("4222_rab_experience_studio.sql", "service read"),
  "rab_finance_corrective_links": postBaselineDeny("4231_rab_finance_case_followup.sql", "service read"),
  "rab_finance_decisions": postBaselineDeny("4393_rab_loss_share.sql", "service read"),
  "rab_finance_followups": postBaselineDeny("4231_rab_finance_case_followup.sql", "service read"),
  "rab_finance_operators": postBaselineDeny("4392_rab_refund_reconciliation.sql", "no service read"),
  "rab_gap_briefs": postBaselineDeny("4224_rab_trip_gap_and_introductions.sql", "service read"),
  "rab_gap_feedback": postBaselineDeny("4224_rab_trip_gap_and_introductions.sql", "service read"),
  "rab_gap_recovery_consents": postBaselineDeny("4228_rab_outing_recovery.sql", "service read"),
  "rab_internal_holds": postBaselineDeny("4406_rab_discreet_endings.sql", "service read"),
  "rab_intro_contact_reports": postBaselineDeny("4229_rab_pilot_outcomes.sql", "service read"),
  "rab_intro_trials": postBaselineDeny("4229_rab_pilot_outcomes.sql", "service read"),
  "rab_introductions": postBaselineDeny("4224_rab_trip_gap_and_introductions.sql", "service read"),
  "rab_inventory_batches": postBaselineDeny("4201_rab_scoped_inventory.sql", "service read"),
  "rab_inventory_requests": postBaselineDeny("4201_rab_scoped_inventory.sql", "service read"),
  "rab_late_rescues": postBaselineDeny("4207_rab_late_rescue.sql", "service read"),
  "rab_meetup_devices": postBaselineDeny("4212_rab_approach.sql", "service read"),
  "rab_owner_absences": postBaselineDeny("4218_rab_coordinator_owner.sql", "service read"),
  "rab_owner_operations": postBaselineDeny("4218_rab_coordinator_owner.sql", "service read"),
  "rab_party_epochs": postBaselineDeny("4201_rab_scoped_inventory.sql", "service read"),
  "rab_payer_reservations": postBaselineDeny("4232_rab_payer_reservation_evidence.sql", "service read"),
  "rab_payout_reconciliations": postBaselineDeny("4394_rab_single_payout_path.sql", "service read"),
  "rab_payout_responsibility": postBaselineDeny("4313_rab_payout_responsibility.sql", "service read"),
  "rab_payout_switch": postBaselineDeny("4394_rab_single_payout_path.sql", "no service read"),
  "rab_pilot_delays": postBaselineDeny("4316_rab_pilot_rescue_openings.sql", "service read"),
  "rab_pilot_enrollments": postBaselineDeny("4225_rab_marketplace_reads.sql", "service read"),
  "rab_pilot_markets": postBaselineDeny("4227_rab_pilot_assignments.sql", "service read"),
  "rab_plan_positions": postBaselineDeny("4215_rab_required_roles.sql", "service read"),
  "rab_plan_receipts": postBaselineDeny("4209_rab_service_plans.sql", "service read"),
  "rab_proposal_effort": postBaselineDeny("4227_rab_pilot_assignments.sql", "service read"),
  "rab_provider_evidence": postBaselineDeny("4201_rab_scoped_inventory.sql", "service read"),
  "rab_radar_deliveries": postBaselineDeny("4223_rab_radar_and_staffing.sql", "service read"),
  "rab_radar_preferences": postBaselineDeny("4223_rab_radar_and_staffing.sql", "service read"),
  "rab_referral_requests": postBaselineDeny("4226_rab_referral_consent.sql", "service read"),
  "rab_refund_reconciliations": postBaselineDeny("4392_rab_refund_reconciliation.sql", "service read"),
  "rab_rescue_meetups": postBaselineDeny("4208_rab_rescue_meetup.sql", "service read"),
  "rab_rescue_policies": postBaselineDeny("4207_rab_late_rescue.sql", "service read"),
  "rab_rescue_responses": postBaselineDeny("4306_rab_prestart_cash_search.sql", "no service read"),
  "rab_rescue_routes": postBaselineDeny("4316_rab_pilot_rescue_openings.sql", "service read"),
  "rab_review_appeals": postBaselineDeny("4210_rab_review_rights.sql", "service read"),
  "rab_review_effects": postBaselineDeny("4380_rab_review_release_effects.sql", "service read"),
  "rab_review_policies": postBaselineDeny("4210_rab_review_rights.sql", "service read"),
  "rab_segment_correction_terms": postBaselineDeny("4317_rab_reviewed_settlement.sql", "service read"),
  "rab_segment_decisions": postBaselineDeny("4211_rab_segment_settlement.sql", "service read"),
  "rab_segment_settlements": postBaselineDeny("4211_rab_segment_settlement.sql", "service read"),
  "rab_served_segments": postBaselineDeny("4209_rab_service_plans.sql", "service read"),
  "rab_service_members": postBaselineDeny("4209_rab_service_plans.sql", "service read"),
  "rab_service_plans": postBaselineDeny("4209_rab_service_plans.sql", "service read"),
  "rab_slot_watches": postBaselineDeny("4272_rab_exact_slot_alerts.sql", "service read"),
  "rab_source_contracts": postBaselineDeny("4217_rab_source_contracts.sql", "service read"),
  "rab_source_publications": postBaselineDeny("4217_rab_source_contracts.sql", "service read"),
  "rab_staffing_cases": postBaselineDeny("4223_rab_radar_and_staffing.sql", "service read"),
  "rab_trial_participants": postBaselineDeny("4227_rab_pilot_assignments.sql", "service read"),
  "rab_trip_projections": postBaselineDeny("4203_rab_trip_projection.sql", "service read"),
  "rab_unsubmitted_releases": postBaselineDeny("4287_rab_unsubmitted_reservation.sql", "no service read"),
  "rank_event_outcome_receipts": { class: "RLS_REQUIRED", policyCount: 4, migration: "3420_rank_events_outcome_receipts.sql" },
  "ranking_debug_access_log": postBaselineDeny("4054_discovery_ranking_debug_incidents.sql", "no service read"),
  "ranking_debug_incident_subjects": postBaselineDeny("4054_discovery_ranking_debug_incidents.sql", "no service read"),
  "ranking_debug_incidents": postBaselineDeny("4054_discovery_ranking_debug_incidents.sql", "no service read"),
  "recommendations": { class: "RLS_REQUIRED", policyCount: 6, migration: "3376_discovery_recommendations_per_request.sql" },
  "recording_capture_stamps": { class: "RLS_REQUIRED", policyCount: 1, migration: "4019_recording_capture_stamps.sql" },
  "rent_buddy_booking_payments": postBaselineDeny("3931_rent_buddy_payments.sql", "service read"),
  "rent_buddy_commission_entries": postBaselineDeny("4079_verified_booking_commission.sql", "no service read"),
  "rent_buddy_commission_event_bindings": postBaselineDeny("4079_verified_booking_commission.sql", "no service read"),
  "rent_buddy_commission_proofs": postBaselineDeny("4079_verified_booking_commission.sql", "no service read"),
  "rent_buddy_earnings_entries": postBaselineDeny("2901_rent_buddy_earnings_entries.sql", "service read"),
  "rent_buddy_landmark_photos": postBaselineDeny("4045_rent_buddy_landmark_photos.sql", "service read"),
  "rent_buddy_ledger_allocation_cursors": postBaselineDeny("4074_booking_allocation_contract.sql", "no service read"),
  "rent_buddy_monthly_payouts": postBaselineDeny("3931_rent_buddy_payments.sql", "service read"),
  "rent_buddy_package_itineraries": postBaselineDeny("4044_rent_buddy_package_itineraries.sql", "service read"),
  "rent_buddy_payment_recipients": postBaselineDeny("3931_rent_buddy_payments.sql", "service read"),
  "rent_buddy_payment_refunds": postBaselineDeny("3931_rent_buddy_payments.sql", "service read"),
  "rent_buddy_trip_shares": postBaselineDeny("4046_rent_buddy_host_trip_sharing.sql", "service read"),
  "roam_activity_deliveries": postBaselineDeny("4253_roam_activity.sql", "no service read"),
  "roam_admission_receipts": postBaselineDeny("4233_roam_occurrence_admission.sql", "no service read"),
  "roam_approval_restarts": postBaselineDeny("4430_roam_approval_restart.sql", "no service read"),
  "roam_assistance_consent": postBaselineDeny("4236_roam_assisted_offers.sql", "no service read"),
  "roam_assistance_grants": postBaselineDeny("4236_roam_assisted_offers.sql", "no service read"),
  "roam_assisted_offers": postBaselineDeny("4236_roam_assisted_offers.sql", "no service read"),
  "roam_block_endings": postBaselineDeny("4391_roam_withdrawal_hold.sql", "no service read"),
  "roam_bulletin_owners": postBaselineDeny("4241_roam_delivery_sources.sql", "no service read"),
  "roam_bulletin_versions": postBaselineDeny("4241_roam_delivery_sources.sql", "no service read"),
  "roam_calendar_links": postBaselineDeny("4389_roam_calendar.sql", "no service read"),
  "roam_city_models": postBaselineDeny("4238_roam_city_ranking.sql", "no service read"),
  "roam_cohost_invites": postBaselineDeny("4248_roam_public_hosts.sql", "no service read"),
  "roam_community_follows": postBaselineDeny("4252_roam_discovery_catalog.sql", "no service read"),
  "roam_community_posts": postBaselineDeny("4252_roam_discovery_catalog.sql", "no service read"),
  "roam_community_publishers": postBaselineDeny("4252_roam_discovery_catalog.sql", "no service read"),
  "roam_consent_withdrawals": postBaselineDeny("4391_roam_withdrawal_hold.sql", "no service read"),
  "roam_coord_operations": postBaselineDeny("4240_roam_coordinator.sql", "no service read"),
  "roam_core_jobs": postBaselineDeny("4244_roam_core_jobs.sql", "no service read"),
  "roam_delegations": postBaselineDeny("4240_roam_coordinator.sql", "no service read"),
  "roam_delivery_jobs": postBaselineDeny("4236_roam_assisted_offers.sql", "no service read"),
  "roam_entry_bulletins": postBaselineDeny("4236_roam_assisted_offers.sql", "no service read"),
  "roam_feed_facts": postBaselineDeny("4238_roam_city_ranking.sql", "no service read"),
  "roam_final_applications": postBaselineDeny("4236_roam_assisted_offers.sql", "no service read"),
  "roam_first_displays": postBaselineDeny("4238_roam_city_ranking.sql", "no service read"),
  "roam_group_uploads": postBaselineDeny("4249_roam_group_media.sql", "no service read"),
  "roam_inbox_receipts": postBaselineDeny("4241_roam_delivery_sources.sql", "no service read"),
  "roam_media_search_slates": postBaselineDeny("4246_roam_search_evidence.sql", "no service read"),
  "roam_occurrences": postBaselineDeny("4233_roam_occurrence_admission.sql", "no service read"),
  "roam_outing_media": postBaselineDeny("4239_roam_source_recap.sql", "no service read"),
  "roam_parties": postBaselineDeny("4233_roam_occurrence_admission.sql", "no service read"),
  "roam_public_signals": postBaselineDeny("4238_roam_city_ranking.sql", "no service read"),
  "roam_retired_trip_stops": postBaselineDeny("4251_roam_retired_trip_stops.sql", "no service read"),
  "roam_review_endings": postBaselineDeny("4391_roam_withdrawal_hold.sql", "no service read"),
  "roam_reviewed_cards": postBaselineDeny("4234_roam_public_live_plans.sql", "no service read"),
  "roam_signal_publishers": postBaselineDeny("4242_roam_signal_ingestion.sql", "no service read"),
  "roam_trip_coordinators": postBaselineDeny("4240_roam_coordinator.sql", "no service read"),
  "roam_trip_links": postBaselineDeny("4235_roam_trip_coordination.sql", "no service read"),
  "roam_watch_selections": postBaselineDeny("4243_roam_watch_context.sql", "no service read"),
  "roam_watch_slates": postBaselineDeny("4247_roam_watch_pages.sql", "no service read"),
  "route_flow_contribution_consent": { class: "RLS_REQUIRED", policyCount: 2, migration: "2224_route_hop_signal.sql" },
  "route_plan_completed_quotes": postBaselineDeny("4264_event_menu_owner_workflows.sql", "service read"),
  "route_plan_quote_requests": postBaselineDeny("4264_event_menu_owner_workflows.sql", "service read"),
  "routes_api_daily_trip_usage": postBaselineDeny("3973_trip_routes_api_user_trip_shares.sql", "service read"),
  "routes_api_daily_usage": postBaselineDeny("3971_trip_routes_api_spend_gate.sql", "service read"),
  "routes_api_daily_user_usage": postBaselineDeny("3973_trip_routes_api_user_trip_shares.sql", "service read"),
  "routes_api_layover_session_usage": postBaselineDeny("3856_layover_routes_session_budget.sql", "service read"),
  "routes_api_layover_user_daily_usage": postBaselineDeny("3856_layover_routes_session_budget.sql", "service read"),
  "safe_return_pending_alerts": postBaselineDeny("4413_safe_return_missed_alerts.sql", "service read"),
  "safe_return_start_receipts": postBaselineDeny("4360_safe_return_start_receipts.sql", "no service read"),
  "scheduler_watermarks": postBaselineDeny("3505_scheduler_watermarks.sql", "service read"),
  "schema_migration_ledger": postBaselineDeny("2254_schema_migration_ledger.sql", "service read"),
  "sensing_anon_contributions": { class: "RLS_REQUIRED", policyCount: 1, migration: "2315_sensing_anon_contributions.sql" },
  "sensing_consent_grants": postBaselineDeny("3703_sensing_consent_grants.sql", "service read"),
  "sensing_contribution_sessions": { class: "RLS_REQUIRED", policyCount: 1, migration: "2480_sensing_contribution_sessions.sql" },
  "sensing_published_aggregates": { class: "RLS_REQUIRED", policyCount: 1, migration: "3110_sensing_published_aggregates.sql" },
  "sources": { class: "RLS_REQUIRED", policyCount: 2, migration: "2121_source_registry.sql" },
  "story_publication_receipts": { class: "RLS_REQUIRED", policyCount: 1, migration: "4410_story_publication_receipts.sql" },
  "story_purge_queue": postBaselineDeny("2998_story_retention.sql", "service read"),
  "tag_display_revision": postBaselineDeny("4056_tag_display_revision.sql", "service read"),
  "telegraph_forward_media_jobs": postBaselineDeny("4016_telegraph_attachment_forwards.sql", "service read"),
  "telegraph_memory_sources": postBaselineDeny("4015_telegraph_memory_sources.sql", "service read"),
  "telegraph_outbox": postBaselineDeny("2810_telegraph_message_kernel.sql", "service read"),
  "telegraph_outcome_feedback": postBaselineDeny("4017_telegraph_outcome_feedback.sql", "service read"),
  "telegraph_report_evidence": postBaselineDeny("2812_telegraph_report_evidence.sql", "service read"),
  "telegraph_thread_controls": postBaselineDeny("3661_telegraph_group_controls.sql", "service read"),
  "telegraph_thread_member_mutes": postBaselineDeny("3661_telegraph_group_controls.sql", "service read"),
  "trail_audit_staff_assignments": postBaselineDeny("4053_trail_audit_minimization.sql", "no service read"),
  "trail_content_suggestions": { class: "RLS_REQUIRED", policyCount: 4, migration: "3488_trail_content_suggestions.sql" },
  "trail_edges": { class: "RLS_REQUIRED", policyCount: 6, migration: "2910_discovery_trails.sql" },
  "trail_fare_bookings": postBaselineDeny("4278_trail_fare_authority.sql", "no service read"),
  "trail_fare_credit_requests": postBaselineDeny("4285_trail_fare_commands.sql", "no service read"),
  "trail_fare_disputes": postBaselineDeny("4320_trail_fare_disputes.sql", "no service read"),
  "trail_fare_instructions": postBaselineDeny("4278_trail_fare_authority.sql", "no service read"),
  "trail_fare_intent_links": postBaselineDeny("4278_trail_fare_authority.sql", "no service read"),
  "trail_fare_observations": postBaselineDeny("4278_trail_fare_authority.sql", "no service read"),
  "trail_fare_outside_returns": postBaselineDeny("4395_trail_payment_cancellation.sql", "no service read"),
  "trail_follows": { class: "RLS_REQUIRED", policyCount: 5, migration: "2910_discovery_trails.sql" },
  "trail_health_snapshots": { class: "RLS_REQUIRED", policyCount: 4, migration: "2910_discovery_trails.sql" },
  "trail_itinerary_contributions": postBaselineDeny("4269_whole_trail_reviews.sql", "service read"),
  "trail_itinerary_decisions": postBaselineDeny("4269_whole_trail_reviews.sql", "service read"),
  "trail_itinerary_layouts": postBaselineDeny("4269_whole_trail_reviews.sql", "service read"),
  "trail_itinerary_quotes": postBaselineDeny("4269_whole_trail_reviews.sql", "service read"),
  "trail_itinerary_requests": postBaselineDeny("4269_whole_trail_reviews.sql", "service read"),
  "trail_itinerary_versions": postBaselineDeny("4269_whole_trail_reviews.sql", "service read"),
  "trail_member_exposures": { class: "RLS_REQUIRED", policyCount: 4, migration: "3487_trail_member_exposures.sql" },
  "trail_mixed_recoveries": postBaselineDeny("4283_trail_mixed_recovery.sql", "no service read"),
  "trail_party_funding": postBaselineDeny("4281_trail_party_funding.sql", "no service read"),
  "trail_party_funding_releases": postBaselineDeny("4281_trail_party_funding.sql", "no service read"),
  "trail_personal_routine_decisions": postBaselineDeny("4282_trail_personal_routines.sql", "no service read"),
  "trail_posted_fare_movements": postBaselineDeny("4284_trail_departure.sql", "no service read"),
  "trail_relations": { class: "RLS_REQUIRED", policyCount: 4, migration: "3416_trail_relations_projection.sql" },
  "trail_reports": { class: "RLS_REQUIRED", policyCount: 4, migration: "2910_discovery_trails.sql" },
  "trail_retired_replacements": postBaselineDeny("4369_trail_retired_replacement.sql", "no service read"),
  "trail_service_observations": postBaselineDeny("4296_trail_service_payments.sql", "no service read"),
  "trails": { class: "RLS_REQUIRED", policyCount: 6, migration: "2910_discovery_trails.sql" },
  "trend_integrity_reviews": { class: "RLS_REQUIRED", policyCount: 4, migration: "3486_trail_moderation_audit.sql" },
  "trip_command_receipts": postBaselineDeny("2420_trip_kernel_foundation.sql", "service read"),
  "trip_commitment_recurrences": { class: "RLS_REQUIRED", policyCount: 1, migration: "2797_trip_commitment_recurrences.sql" },
  "trip_commitments": { class: "RLS_REQUIRED", policyCount: 1, migration: "2761_trip_legs_and_commitments.sql" },
  "trip_decision_tasks": { class: "RLS_REQUIRED", policyCount: 1, migration: "2762_trip_goals_decisions_risks.sql" },
  "trip_decisions": { class: "RLS_REQUIRED", policyCount: 1, migration: "2781_trip_decisions_ledger.sql" },
  "notification_allowance_assignments": postBaselineDeny("4508_notification_shared_allowance.sql", "service read"),
  "notification_allowance_objections": postBaselineDeny("4508_notification_shared_allowance.sql", "service read"),
  "notification_allowance_policies": postBaselineDeny("4508_notification_shared_allowance.sql", "service read"),
  "notification_allowance_switches": postBaselineDeny("4508_notification_shared_allowance.sql", "service read"),
  "notification_allowance_trials": postBaselineDeny("4508_notification_shared_allowance.sql", "service read"),
  "notification_allowance_units": postBaselineDeny("4508_notification_shared_allowance.sql", "service read"),
  "trip_departure_notices": postBaselineDeny("4441_trip_departure_notices.sql", "no service read"),
  "trip_disruptions": { class: "RLS_REQUIRED", policyCount: 1, migration: "2785_trip_disruptions_and_derived_events.sql" },
  "trip_events": postBaselineDeny("2420_trip_kernel_foundation.sql", "service read"),
  "trip_goals": { class: "RLS_REQUIRED", policyCount: 1, migration: "2762_trip_goals_decisions_risks.sql" },
  "trip_group_review_requests": postBaselineDeny("4267_trips_group_review_owners.sql", "service read"),
  "trip_group_review_responses": postBaselineDeny("4267_trips_group_review_owners.sql", "service read"),
  "trip_invitation_response_scope": postBaselineDeny("4327_trip_invitation_replay.sql", "service read"),
  "trip_legs": { class: "RLS_REQUIRED", policyCount: 1, migration: "2761_trip_legs_and_commitments.sql" },
  "trip_map_projection_applied": postBaselineDeny("2520_trip_map_projection_worker.sql", "service read"),
  "trip_map_projections": postBaselineDeny("2520_trip_map_projection_worker.sql", "service read"),
  "trip_meeting_checkpoint_participants": { class: "RLS_REQUIRED", policyCount: 1, migration: "2794_trip_meeting_checkpoints.sql" },
  "trip_meeting_checkpoints": { class: "RLS_REQUIRED", policyCount: 1, migration: "2794_trip_meeting_checkpoints.sql" },
  "trip_native_suggestions": postBaselineDeny("4268_native_visit_selection.sql", "service read"),
  "trip_nearby_epochs": { class: "RLS_REQUIRED", policyCount: 1, migration: "4013_trip_nearby_checkpoints.sql" },
  "trip_nearby_observations": { class: "RLS_REQUIRED", policyCount: 1, migration: "4013_trip_nearby_checkpoints.sql" },
  "trip_nearby_revocations": { class: "RLS_REQUIRED", policyCount: 1, migration: "4013_trip_nearby_checkpoints.sql" },
  "trip_nearby_sessions": { class: "RLS_REQUIRED", policyCount: 1, migration: "4013_trip_nearby_checkpoints.sql" },
  "trip_organizer_offers": postBaselineDeny("4291_trip_organizer_handover.sql", "service read"),
  "trip_outbox": postBaselineDeny("2420_trip_kernel_foundation.sql", "service read"),
  "trip_outcomes": { class: "RLS_REQUIRED", policyCount: 1, migration: "2763_trip_presence_proposals_snapshots_outcomes.sql" },
  "trip_place_copy_receipts": postBaselineDeny("4292_trip_reusable_places.sql", "no service read"),
  "trip_plan_item_audience": postBaselineDeny("3727_trip_plan_item_audience.sql", "service read"),
  "trip_plan_participants": { class: "RLS_REQUIRED", policyCount: 1, migration: "2771_trip_plan_participants.sql" },
  "trip_presence": { class: "RLS_REQUIRED", policyCount: 1, migration: "2763_trip_presence_proposals_snapshots_outcomes.sql" },
  "trip_private_anchor_shares": postBaselineDeny("3970_trip_private_anchor_shares.sql", "service read"),
  "trip_proposal_votes": { class: "RLS_REQUIRED", policyCount: 1, migration: "2774_trip_proposal_governance.sql" },
  "trip_proposals": { class: "RLS_REQUIRED", policyCount: 1, migration: "2763_trip_presence_proposals_snapshots_outcomes.sql" },
  "trip_reservation_calendar_reviews": postBaselineDeny("4295_trail_imported_commitments.sql", "no service read"),
  "trip_reservation_events": { class: "RLS_REQUIRED", policyCount: 1, migration: "2784_trip_reservation_history.sql" },
  "trip_reservation_import_receipts": postBaselineDeny("4300_trip_reservation_import.sql", "no service read"),
  "trip_reservation_links": postBaselineDeny("4304_trip_reservation_links.sql", "no service read"),
  "trip_return_invitations": postBaselineDeny("4328_trip_return_invitations.sql", "service read"),
  "trip_risks": { class: "RLS_REQUIRED", policyCount: 1, migration: "2762_trip_goals_decisions_risks.sql" },
  "trip_snapshots": { class: "RLS_REQUIRED", policyCount: 1, migration: "2763_trip_presence_proposals_snapshots_outcomes.sql" },
  "trip_stages": { class: "RLS_REQUIRED", policyCount: 1, migration: "2760_trip_stages.sql" },
  "trip_subgroup_members": { class: "RLS_REQUIRED", policyCount: 1, migration: "2780_trip_subgroups.sql" },
  "trip_subgroups": { class: "RLS_REQUIRED", policyCount: 1, migration: "2780_trip_subgroups.sql" },
  "trip_transport_policies": { class: "RLS_REQUIRED", policyCount: 1, migration: "2793_trip_transport_policies.sql" },
  "trip_transport_segments": { class: "RLS_REQUIRED", policyCount: 1, migration: "2782_trip_transport_segments.sql" },
  "wall_session_intents": postBaselineDeny("2271_wall_session_intents.sql", "service read"),
  "wall_telemetry_events": postBaselineDeny("2308_wall_telemetry_events.sql", "service read"),
};

export const RLS_DISPOSITIONS: Record<string, RlsDisposition> = {
  "activity_events": { class: "RLS_REQUIRED", policyCount: 1 },
  "admin_access_log": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "age_limit_audit_log": { class: "RLS_REQUIRED", policyCount: 1 },
  "airport_profiles": { class: "RLS_REQUIRED", policyCount: 1 },
  "appeals": { class: "RLS_REQUIRED", policyCount: 2 },
  "availability_nudges": { class: "RLS_REQUIRED", policyCount: 2 },
  "blocks": { class: "RLS_REQUIRED", policyCount: 6 },
  "buddy_availability_exceptions": { class: "RLS_REQUIRED", policyCount: 4 },
  "buddy_booking_change_requests": { class: "RLS_REQUIRED", policyCount: 2 },
  "buddy_booking_events": { class: "RLS_REQUIRED", policyCount: 2 },
  "buddy_services": { class: "RLS_REQUIRED", policyCount: 4 },
  "call_moderation_actions": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "call_participants": { class: "RLS_REQUIRED", policyCount: 1 },
  "call_preferences": { class: "RLS_REQUIRED", policyCount: 3 },
  "call_sessions": { class: "RLS_REQUIRED", policyCount: 1 },
  "canonical_locations": { class: "RLS_REQUIRED", policyCount: 1 },
  "circle_age_settings": { class: "RLS_REQUIRED", policyCount: 2 },
  "circle_audit_events": { class: "RLS_REQUIRED", policyCount: 2 },
  "circle_checkins": { class: "RLS_REQUIRED", policyCount: 3 },
  "circle_context_settings": { class: "RLS_REQUIRED", policyCount: 2 },
  "circle_invites": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification. Flagged in docs/RECONCILIATION-PACKET.md §5.4 (Class A) as user-facing -- deny-all-by-design here may be an oversight rather than a decision; needs explicit owner confirmation, not inherited silence." },
  "circle_meeting_points": { class: "RLS_REQUIRED", policyCount: 1 },
  "circle_member_visibility_overrides": { class: "RLS_REQUIRED", policyCount: 2 },
  "circle_memberships": { class: "RLS_REQUIRED", policyCount: 4 },
  "circle_presence": { class: "RLS_REQUIRED", policyCount: 3 },
  "circle_visibility_settings": { class: "RLS_REQUIRED", policyCount: 2 },
  "circles": { class: "RLS_REQUIRED", policyCount: 3 },
  "city_country_geocode_cache": { class: "RLS_REQUIRED", policyCount: 1 },
  "city_timezones": { class: "RLS_REQUIRED", policyCount: 1 },
  "close_friends": { class: "RLS_REQUIRED", policyCount: 1 },
  "collection_items": { class: "RLS_REQUIRED", policyCount: 1 },
  "collections": { class: "RLS_REQUIRED", policyCount: 1 },
  "comment_likes": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification. Flagged in docs/RECONCILIATION-PACKET.md §5.4 (Class A) as user-facing -- deny-all-by-design here may be an oversight rather than a decision; needs explicit owner confirmation, not inherited silence." },
  "compass_abuse_flags": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_active_user_badges": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_active_user_events": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_active_user_scores": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_admin_actions": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_admin_weight_sets": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_algorithm_versions": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_analytics": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_analytics_events": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_cache_invalidations": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_category_reputation": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_city_confidence": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_city_models": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_city_reputation": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_content_freshness": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_conversation_messages": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_conversations": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_eligibility_logs": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_explanation_reasons": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_feed_cache": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_feed_sections": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_feedback": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_feedback_events": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_frontload_rules": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_graph_edges": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_graph_nodes": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_intent_modes": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_live_sessions": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_media_preload_manifest": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_memories": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_notification_decisions": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_outcome_events": { class: "RLS_REQUIRED", policyCount: 2 },
  "compass_preload_events": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_preload_queue": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_privacy_guard_logs": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_recent_context": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_recommendation_scores": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_rollbacks": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_safety_filter_logs": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_sense_nudges": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_sense_settings": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_served_recommendations": { class: "RLS_REQUIRED", policyCount: 2 },
  "compass_settings": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_suspension_requests": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_testing_scenarios": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_user_context_snapshots": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_user_navigation_patterns": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_user_preferences": { class: "RLS_REQUIRED", policyCount: 3 },
  "compass_user_profiles": { class: "RLS_REQUIRED", policyCount: 1 },
  "compass_visibility_boosts": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "compass_visibility_cooldowns": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "content_distribution_stats": { class: "RLS_REQUIRED", policyCount: 1 },
  "content_stamps": { class: "RLS_REQUIRED", policyCount: 3 },
  "content_translations": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "country_essentials": { class: "RLS_REQUIRED", policyCount: 2 },
  "country_metadata": { class: "RLS_REQUIRED", policyCount: 2 },
  "creator_activity_scores": { class: "RLS_REQUIRED", policyCount: 1 },
  "daily_briefs": { class: "RLS_REQUIRED", policyCount: 1 },
  "delayed_post_location_events": { class: "RLS_REQUIRED", policyCount: 2 },
  "destination_identities": { class: "RLS_REQUIRED", policyCount: 2 },
  "devices": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification. Flagged in docs/RECONCILIATION-PACKET.md §5.4 (Class A) as user-facing -- deny-all-by-design here may be an oversight rather than a decision; needs explicit owner confirmation, not inherited silence." },
  "discovery_cache": { class: "RLS_REQUIRED", policyCount: 2 },
  "discovery_geocode_cache": { class: "RLS_REQUIRED", policyCount: 2 },
  "discovery_place_reports": { class: "RLS_REQUIRED", policyCount: 2 },
  "discovery_place_saves": { class: "RLS_REQUIRED", policyCount: 2 },
  "discovery_places": { class: "RLS_REQUIRED", policyCount: 7 },
  "discovery_shadow_serves": { class: "RLS_REQUIRED", policyCount: 2 },
  "entry_requirements": { class: "RLS_REQUIRED", policyCount: 2 },
  "event_activity_log": { class: "RLS_REQUIRED", policyCount: 2 },
  "event_agenda_items": { class: "RLS_REQUIRED", policyCount: 1 },
  "event_attendee_states": { class: "RLS_REQUIRED", policyCount: 3 },
  "event_attendees": { class: "RLS_REQUIRED", policyCount: 2 },
  "event_cohosts": { class: "RLS_REQUIRED", policyCount: 3 },
  "event_drafts": { class: "RLS_REQUIRED", policyCount: 2 },
  "event_invites": { class: "RLS_REQUIRED", policyCount: 3 },
  "event_join_requests": { class: "RLS_REQUIRED", policyCount: 3 },
  "event_media": { class: "RLS_REQUIRED", policyCount: 3 },
  "event_posts": { class: "RLS_REQUIRED", policyCount: 3 },
  "event_reminders": { class: "RLS_REQUIRED", policyCount: 2 },
  "event_reports": { class: "RLS_REQUIRED", policyCount: 3 },
  "event_reviews": { class: "RLS_REQUIRED", policyCount: 3 },
  "event_roles": { class: "RLS_REQUIRED", policyCount: 2 },
  "event_rsvps": { class: "RLS_REQUIRED", policyCount: 3 },
  "event_saves": { class: "RLS_REQUIRED", policyCount: 1 },
  "event_share_links": { class: "RLS_REQUIRED", policyCount: 2 },
  "event_updates": { class: "RLS_REQUIRED", policyCount: 2 },
  "event_waitlist": { class: "RLS_REQUIRED", policyCount: 3 },
  "events": { class: "RLS_REQUIRED", policyCount: 4 },
  "external_place_references": { class: "RLS_REQUIRED", policyCount: 1 },
  "feature_flag_audit_log": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "feature_flags": { class: "RLS_REQUIRED", policyCount: 1 },
  "friend_requests": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "fsq_city_ingests": { class: "RLS_REQUIRED", policyCount: 2 },
  "fsq_places": { class: "RLS_REQUIRED", policyCount: 2 },
  "fx_rates": { class: "RLS_REQUIRED", policyCount: 2 },
  "generated_visuals": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "geo_zones": { class: "RLS_REQUIRED", policyCount: 6 },
  "geofence_admin_settings": { class: "RLS_REQUIRED", policyCount: 3 },
  "hashtag_reports": { class: "RLS_REQUIRED", policyCount: 5 },
  "hashtag_usage": { class: "RLS_REQUIRED", policyCount: 4 },
  "hashtags": { class: "RLS_REQUIRED", policyCount: 4 },
  "hidden_gem_reports": { class: "RLS_REQUIRED", policyCount: 2 },
  "hidden_gem_saves": { class: "RLS_REQUIRED", policyCount: 3 },
  "hidden_gem_verifications": { class: "RLS_REQUIRED", policyCount: 2 },
  "hidden_gem_visits": { class: "RLS_REQUIRED", policyCount: 2 },
  "hidden_gems": { class: "RLS_REQUIRED", policyCount: 4 },
  "highlight_likes": { class: "RLS_REQUIRED", policyCount: 5 },
  "highlight_replies": { class: "RLS_REQUIRED", policyCount: 4 },
  "highlight_reports": { class: "RLS_REQUIRED", policyCount: 3 },
  "highlight_views": { class: "RLS_REQUIRED", policyCount: 5 },
  "highlights": { class: "RLS_REQUIRED", policyCount: 5 },
  "identity_verifications": { class: "RLS_REQUIRED", policyCount: 1 },
  "job_health": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "key_packages": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification. Flagged in docs/RECONCILIATION-PACKET.md §5.4 (Class A) as user-facing -- deny-all-by-design here may be an oversight rather than a decision; needs explicit owner confirmation, not inherited silence." },
  "layover_events": { class: "RLS_REQUIRED", policyCount: 1 },
  "layover_plan_stops": { class: "RLS_REQUIRED", policyCount: 1 },
  "layover_recommendations": { class: "RLS_REQUIRED", policyCount: 1 },
  "layover_sessions": { class: "RLS_REQUIRED", policyCount: 1 },
  "live_place_recap_chapters": { class: "RLS_REQUIRED", policyCount: 1 },
  "live_place_recap_snapshots": { class: "RLS_REQUIRED", policyCount: 1 },
  "live_place_recap_sources": { class: "RLS_REQUIRED", policyCount: 1 },
  "live_place_recap_versions": { class: "RLS_REQUIRED", policyCount: 1 },
  "live_place_recaps": { class: "RLS_REQUIRED", policyCount: 1 },
  "local_guide_contributions": { class: "RLS_REQUIRED", policyCount: 2 },
  "local_guide_profiles": { class: "RLS_REQUIRED", policyCount: 4 },
  "location_preferences": { class: "RLS_REQUIRED", policyCount: 3 },
  "location_sessions": { class: "RLS_REQUIRED", policyCount: 4 },
  "location_snapshots": { class: "RLS_REQUIRED", policyCount: 1 },
  "location_trust_events": { class: "RLS_REQUIRED", policyCount: 1 },
  "map_pins": { class: "RLS_REQUIRED", policyCount: 4 },
  "media_assets": { class: "RLS_REQUIRED", policyCount: 1 },
  "media_attachments": { class: "RLS_REQUIRED", policyCount: 1 },
  "media_dedup_groups": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "media_dedup_memberships": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "media_events": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "media_ranking_snapshots": { class: "RLS_REQUIRED", policyCount: 1 },
  "media_stamp_reactions": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "meetup_invites": { class: "RLS_REQUIRED", policyCount: 5 },
  "meetup_time_options": { class: "RLS_REQUIRED", policyCount: 4 },
  "meetup_time_votes": { class: "RLS_REQUIRED", policyCount: 3 },
  "meetups": { class: "RLS_REQUIRED", policyCount: 4 },
  "memories": { class: "RLS_REQUIRED", policyCount: 2 },
  "memory_items": { class: "RLS_REQUIRED", policyCount: 2 },
  "memory_likes": { class: "RLS_REQUIRED", policyCount: 2 },
  "memory_saves": { class: "RLS_REQUIRED", policyCount: 1 },
  "memory_tags": { class: "RLS_REQUIRED", policyCount: 4 },
  "message_reports": { class: "RLS_REQUIRED", policyCount: 1 },
  "message_requests": { class: "RLS_REQUIRED", policyCount: 3 },
  "message_thread_members": { class: "RLS_REQUIRED", policyCount: 2 },
  "message_threads": { class: "RLS_REQUIRED", policyCount: 1 },
  "message_translations": { class: "RLS_REQUIRED", policyCount: 3 },
  "messages": { class: "RLS_REQUIRED", policyCount: 4 },
  "moderation_actions": { class: "RLS_REQUIRED", policyCount: 1 },
  "moderation_reports": { class: "RLS_REQUIRED", policyCount: 3 },
  "neighborhood_areas": { class: "RLS_REQUIRED", policyCount: 2 },
  "notification_category_preferences": { class: "RLS_REQUIRED", policyCount: 3 },
  "notification_delivery_attempts": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "notification_devices": { class: "RLS_REQUIRED", policyCount: 1 },
  "notification_preferences": { class: "RLS_REQUIRED", policyCount: 3 },
  "notifications": { class: "RLS_REQUIRED", policyCount: 1 },
  "passport_contribution_events": { class: "RLS_REQUIRED", policyCount: 6 },
  "passport_memories": { class: "RLS_REQUIRED", policyCount: 6 },
  "passport_postcards": { class: "RLS_REQUIRED", policyCount: 4 },
  "passport_stamps": { class: "RLS_REQUIRED", policyCount: 7 },
  "passport_stamps_gps": { class: "RLS_REQUIRED", policyCount: 5 },
  "passport_visibility_preferences": { class: "RLS_REQUIRED", policyCount: 5 },
  "place_ai_summaries": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "place_best_of": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "place_cache_invalidation_queue": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "place_coverage_buckets": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "place_days": { class: "RLS_REQUIRED", policyCount: 1 },
  "place_image_reports": { class: "RLS_REQUIRED", policyCount: 1 },
  "place_living_cache": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "place_merge_log": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "place_mismatch_reports": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "place_profiles": { class: "RLS_REQUIRED", policyCount: 1 },
  "place_top_contributors": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "place_votes": { class: "RLS_REQUIRED", policyCount: 1 },
  "places": { class: "RLS_REQUIRED", policyCount: 1 },
  "plan_attendance_events": { class: "RLS_REQUIRED", policyCount: 3 },
  "plan_checkins": { class: "RLS_REQUIRED", policyCount: 7 },
  "plan_editors": { class: "RLS_REQUIRED", policyCount: 1 },
  "plan_geofences": { class: "RLS_REQUIRED", policyCount: 5 },
  "portava_featured": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "post_bucket_ledger": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "post_edits": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "post_event_links": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "post_hides": { class: "RLS_REQUIRED", policyCount: 1 },
  "post_impressions": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "post_media": { class: "RLS_REQUIRED", policyCount: 5 },
  "post_media_moderation_ledger": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "post_reactions": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification. Flagged in docs/RECONCILIATION-PACKET.md §5.4 (Class A) as user-facing -- deny-all-by-design here may be an oversight rather than a decision; needs explicit owner confirmation, not inherited silence." },
  "post_saves": { class: "RLS_REQUIRED", policyCount: 5 },
  "post_shares": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification. Flagged in docs/RECONCILIATION-PACKET.md §5.4 (Class A) as user-facing -- deny-all-by-design here may be an oversight rather than a decision; needs explicit owner confirmation, not inherited silence." },
  "posts": { class: "RLS_REQUIRED", policyCount: 5 },
  "posts_comments": { class: "RLS_REQUIRED", policyCount: 5 },
  "posts_likes": { class: "RLS_REQUIRED", policyCount: 5 },
  "price_baselines": { class: "RLS_REQUIRED", policyCount: 2 },
  "profile_emergency_contacts": { class: "RLS_REQUIRED", policyCount: 2 },
  "profile_privacy_settings": { class: "RLS_REQUIRED", policyCount: 2 },
  "profile_views": { class: "RLS_REQUIRED", policyCount: 1 },
  "profiles": { class: "RLS_REQUIRED", policyCount: 3 },
  "pulse_geo_tags": { class: "RLS_REQUIRED", policyCount: 5 },
  "push_retry_queue": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "quick_availability_status": { class: "RLS_REQUIRED", policyCount: 4 },
  "rank_events": { class: "RLS_REQUIRED", policyCount: 2 },
  "ranking_config": { class: "RLS_REQUIRED", policyCount: 1 },
  "ranking_config_audit_log": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "ranking_debug_samples": { class: "RLS_REQUIRED", policyCount: 1 },
  "rent_buddy_addons": { class: "RLS_REQUIRED", policyCount: 3 },
  "rent_buddy_admin_access_logs": { class: "RLS_REQUIRED", policyCount: 1 },
  "rent_buddy_admin_actions": { class: "RLS_REQUIRED", policyCount: 1 },
  "rent_buddy_admin_response_templates": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_applications": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_availability": { class: "RLS_REQUIRED", policyCount: 3 },
  "rent_buddy_beta_access": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_booking_addons": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_booking_extensions": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_bookings": { class: "RLS_REQUIRED", policyCount: 3 },
  "rent_buddy_city_restrictions": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_city_rollouts": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_disputes": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_earnings_ledger": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_emergency_contacts_snapshot": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_fee_rules": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_global_controls": { class: "RLS_REQUIRED", policyCount: 1 },
  "rent_buddy_launch_audit_logs": { class: "RLS_REQUIRED", policyCount: 1 },
  "rent_buddy_launch_checklists": { class: "RLS_REQUIRED", policyCount: 1 },
  "rent_buddy_launch_controls": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_marketplace_analytics_events": { class: "RLS_REQUIRED", policyCount: 1 },
  "rent_buddy_match_preferences": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_match_scores": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_offers": { class: "RLS_REQUIRED", policyCount: 3 },
  "rent_buddy_package_stops": { class: "RLS_REQUIRED", policyCount: 3 },
  "rent_buddy_packages": { class: "RLS_REQUIRED", policyCount: 3 },
  "rent_buddy_payouts": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_policy_flags": { class: "RLS_REQUIRED", policyCount: 1 },
  "rent_buddy_pricing_rules": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_profiles": { class: "RLS_REQUIRED", policyCount: 3 },
  "rent_buddy_requests": { class: "RLS_REQUIRED", policyCount: 3 },
  "rent_buddy_review_notes": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "rent_buddy_reviews": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_route_change_requests": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_route_stops": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_safety_checkins": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_safety_events": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_saved": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_search_events": { class: "RLS_REQUIRED", policyCount: 1 },
  "rent_buddy_support_reports": { class: "RLS_REQUIRED", policyCount: 3 },
  "rent_buddy_tag_consents": { class: "RLS_REQUIRED", policyCount: 4 },
  "rent_buddy_tips": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_training_checklist": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_user_limits": { class: "RLS_REQUIRED", policyCount: 2 },
  "rent_buddy_waitlist": { class: "RLS_REQUIRED", policyCount: 2 },
  "report_evidence": { class: "RLS_REQUIRED", policyCount: 1 },
  "reports": { class: "RLS_REQUIRED", policyCount: 1 },
  "reviews": { class: "RLS_REQUIRED", policyCount: 5 },
  "route_legs": { class: "RLS_REQUIRED", policyCount: 2 },
  "route_plan_members": { class: "RLS_REQUIRED", policyCount: 4 },
  "route_plans": { class: "RLS_REQUIRED", policyCount: 5 },
  "route_stops": { class: "RLS_REQUIRED", policyCount: 2 },
  "safe_return_contacts": { class: "RLS_REQUIRED", policyCount: 1 },
  "safe_return_events": { class: "RLS_REQUIRED", policyCount: 1 },
  "safe_return_live_shares": { class: "RLS_REQUIRED", policyCount: 1 },
  "safe_return_sessions": { class: "RLS_REQUIRED", policyCount: 1 },
  "saved_messages": { class: "RLS_REQUIRED", policyCount: 3 },
  "saved_places": { class: "RLS_REQUIRED", policyCount: 2 },
  "search_history": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "shared_moment_audit_events": { class: "RLS_REQUIRED", policyCount: 1 },
  "shared_moment_contributions": { class: "RLS_REQUIRED", policyCount: 1 },
  "shared_moment_memberships": { class: "RLS_REQUIRED", policyCount: 1 },
  "shared_moment_suggestions": { class: "RLS_REQUIRED", policyCount: 1 },
  "shared_moments": { class: "RLS_REQUIRED", policyCount: 1 },
  "stamp_admin_audit_log": { class: "RLS_REQUIRED", policyCount: 1 },
  "stamp_admires": { class: "RLS_REQUIRED", policyCount: 2 },
  "stamp_artwork_definitions": { class: "RLS_REQUIRED", policyCount: 2 },
  "stamp_artwork_versions": { class: "RLS_REQUIRED", policyCount: 2 },
  "stamp_award_events": { class: "RLS_REQUIRED", policyCount: 3 },
  "stamp_campaigns": { class: "RLS_REQUIRED", policyCount: 2 },
  "stamp_collection_items": { class: "RLS_REQUIRED", policyCount: 1 },
  "stamp_collections": { class: "RLS_REQUIRED", policyCount: 1 },
  "stamp_definitions": { class: "RLS_REQUIRED", policyCount: 2 },
  "stamp_generation_queue": { class: "RLS_REQUIRED", policyCount: 1 },
  "stamp_milestones": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "stamp_progress": { class: "RLS_REQUIRED", policyCount: 2 },
  "stamp_reconciliation_log": { class: "RLS_REQUIRED", policyCount: 1 },
  "stories": { class: "RLS_REQUIRED", policyCount: 1 },
  "story_reactions": { class: "RLS_REQUIRED", policyCount: 2 },
  "story_replies": { class: "RLS_REQUIRED", policyCount: 2 },
  "story_views": { class: "RLS_REQUIRED", policyCount: 2 },
  "tags": { class: "RLS_REQUIRED", policyCount: 4 },
  "telegraph_chat_suggestions": { class: "RLS_REQUIRED", policyCount: 3 },
  "thread_reports": { class: "RLS_REQUIRED", policyCount: 1 },
  "traveler_passports": { class: "RLS_REQUIRED", policyCount: 2 },
  "trip_activity_log": { class: "RLS_REQUIRED", policyCount: 1 },
  "trip_area_preferences": { class: "RLS_REQUIRED", policyCount: 2 },
  "trip_autopilot_proposals": { class: "RLS_REQUIRED", policyCount: 1 },
  "trip_autopilot_settings": { class: "RLS_REQUIRED", policyCount: 1 },
  "trip_availability": { class: "RLS_REQUIRED", policyCount: 2 },
  "trip_budget": { class: "RLS_REQUIRED", policyCount: 1 },
  "trip_checklist_items": { class: "RLS_REQUIRED", policyCount: 4 },
  "trip_checklists": { class: "RLS_REQUIRED", policyCount: 3 },
  "trip_crew_location_events": { class: "RLS_REQUIRED", policyCount: 4 },
  "trip_crew_location_preferences": { class: "RLS_REQUIRED", policyCount: 5 },
  "trip_crew_location_sessions": { class: "RLS_REQUIRED", policyCount: 8 },
  "trip_destinations": { class: "RLS_REQUIRED", policyCount: 2 },
  "trip_documents": { class: "RLS_REQUIRED", policyCount: 4 },
  "trip_invite_link_attempts": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "trip_invite_links": { class: "RLS_REQUIRED", policyCount: 2 },
  "trip_join_requests": { class: "RLS_REQUIRED", policyCount: 3 },
  "trip_members": { class: "RLS_REQUIRED", policyCount: 4 },
  "trip_notes": { class: "RLS_REQUIRED", policyCount: 4 },
  "trip_plan_items": { class: "RLS_REQUIRED", policyCount: 3 },
  "trip_readiness_items": { class: "RLS_REQUIRED", policyCount: 2 },
  "trip_readiness_snapshots": { class: "RLS_REQUIRED", policyCount: 2 },
  "trip_reminders": { class: "RLS_REQUIRED", policyCount: 2 },
  "trip_reservations": { class: "RLS_REQUIRED", policyCount: 5 },
  "trip_saved_places": { class: "RLS_REQUIRED", policyCount: 3 },
  "trip_traveler_passports": { class: "RLS_REQUIRED", policyCount: 2 },
  "trips": { class: "RLS_REQUIRED", policyCount: 6 },
  "trust_admin_actions": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "trust_caps": { class: "RLS_REQUIRED", policyCount: 1 },
  "trust_events": { class: "RLS_REQUIRED", policyCount: 1 },
  "trust_profiles": { class: "RLS_REQUIRED", policyCount: 1 },
  "trust_restrictions": { class: "RLS_REQUIRED", policyCount: 1 },
  "trust_reviews": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "trust_settings": { class: "RLS_REQUIRED", policyCount: 1 },
  "universal_stamp_catalog": { class: "RLS_REQUIRED", policyCount: 2 },
  "user_account_states": { class: "RLS_REQUIRED", policyCount: 2 },
  "user_availability": { class: "RLS_REQUIRED", policyCount: 4 },
  "user_deletion_requests": { class: "RLS_REQUIRED", policyCount: 2 },
  "user_follows": { class: "RLS_REQUIRED", policyCount: 5 },
  "user_friendships": { class: "RLS_REQUIRED", policyCount: 2 },
  "user_hashtag_follows": { class: "RLS_REQUIRED", policyCount: 8 },
  "user_interaction_cooldowns": { class: "RLS_REQUIRED", policyCount: 1 },
  "user_location_preferences": { class: "RLS_REQUIRED", policyCount: 3 },
  "user_location_privacy": { class: "RLS_REQUIRED", policyCount: 3 },
  "user_location_state": { class: "RLS_REQUIRED", policyCount: 5 },
  "user_locations": { class: "RLS_REQUIRED", policyCount: 3 },
  "user_message_settings": { class: "RLS_REQUIRED", policyCount: 2 },
  "user_mutes": { class: "RLS_REQUIRED", policyCount: 1 },
  "user_preference_events": { class: "RLS_REQUIRED", policyCount: 1 },
  "user_preference_profiles": { class: "RLS_REQUIRED", policyCount: 1 },
  "user_privacy_settings": { class: "RLS_REQUIRED", policyCount: 1 },
  "user_recent_places": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "user_restrictions": { class: "RLS_REQUIRED", policyCount: 1 },
  "user_saves": { class: "RLS_REQUIRED", policyCount: 2 },
  "user_stamp_showcase": { class: "RLS_REQUIRED", policyCount: 2 },
  "user_stamps": { class: "RLS_REQUIRED", policyCount: 4 },
  "user_suggestion_seen": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "user_trust_scores": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "viewer_creator_fatigue": { class: "RLS_REQUIRED", policyCount: 1 },
  "weather_cache": { class: "DENY_ALL_BY_DESIGN", policyCount: 0, reason: "Baseline-derived 2026-08-19: RLS enabled, zero policies in the committed baseline -- deny-all by construction (only service_role, which bypasses RLS, can read/write this table). Mechanically classified; not yet reviewed for a table-specific justification." },
  "wishlist_places": { class: "RLS_REQUIRED", policyCount: 1 },
};

/* ════════════════════════════════════════════════════════════════════════════
 * RLS POLICY SHAPE RULES — lane B5, 2026-09-07
 * ════════════════════════════════════════════════════════════════════════════
 *
 * Three defect classes that 2334 / 2337 / 2530 / 2531 spent a day repairing by
 * hand, expressed as rules that src/test/rlsPolicyShapeLive.test.ts evaluates
 * against the CI database's live pg_policies on every live-db run, so the NEXT
 * policy of the same shape fails in CI instead of in an audit.
 *
 *   1. A policy that reaches trip_members without BOTH a role gate and a
 *      status gate. trip_members encodes "pending" in two columns (legacy
 *      role='invited', current status='invited'); a predicate reading one of
 *      them admits pending invitees. Includes policies that reach the table
 *      through a public function that carries the defect.
 *   2. A FOR ALL policy with no WITH CHECK. Postgres then reuses USING as the
 *      write check, which is only correct when USING already IS the intended
 *      write predicate.
 *   3. A SELECT policy that admits on `auth.uid() = ANY(<array column>)` with
 *      no crew gate — an array of ids is a grant list, not a membership, and
 *      2337 measured a stranger listed in one reading the row.
 *
 * THESE ARE TEXTUAL. They read the deparsed policy expression as a string and
 * pattern-match it. That is exactly the heuristic that mis-counted 2337's
 * scope in both directions (it reported 24; the true number was 34), and the
 * only honest way to run a textual check is:
 *
 *   - say so (this paragraph);
 *   - enumerate what it CANNOT see and carry that as a captured list, not as
 *     silence: UNGATED_TRIP_MEMBERS_FUNCTIONS below was read from pg_proc on
 *     portava-ci, not guessed;
 *   - pass what it cannot decide only through an EXPLICIT, REVIEWED, NAMED
 *     allowlist that may only shrink — every entry says why it is there and
 *     what removes it;
 *   - FAIL when it examines nothing (assertSnapshotExamined).
 *
 * A green run here means "no policy of these three textual shapes exists on
 * CI outside the named lists". It does not mean the RLS is correct.
 */

/** One row of public.pg_policies_snapshot_v2() (migration 2532). */
export interface PolicySnapshotRow {
  tablename: string;
  policyname: string;
  /** 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE' | 'ALL' as pg_policies spells it. */
  cmd: string;
  /** pg_policies.roles::text, e.g. "{public}", "{authenticated}", "{service_role}". */
  roles: string;
  permissive?: string | null;
  qual: string | null;
  with_check: string | null;
}

export const policyKey = (r: Pick<PolicySnapshotRow, "tablename" | "policyname">): string =>
  `${r.tablename}::${r.policyname}`;

const combinedExpr = (r: PolicySnapshotRow): string => `${r.qual ?? ""} ${r.with_check ?? ""}`;
const normalise = (s: string | null | undefined): string => (s ?? "").replace(/\s+/g, "");

/** Parses "{a,b}" into its members. */
export function parseRoles(roles: string): string[] {
  return roles.replace(/^\{|\}$/g, "").split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
}
export const isServiceRoleOnly = (roles: string): boolean => {
  const rs = parseRoles(roles);
  return rs.length > 0 && rs.every((r) => r === "service_role");
};

/* ── Rule 1: trip_members reachability ─────────────────────────────────────── */

export const TRIP_MEMBERS_TEXT_RE = /\btrip_members\b/;
export const ROLE_GATE_RE = /\brole\b/;
export const STATUS_GATE_RE = /\bstatus\b/;
/** The 2334/2337 helpers. Each encodes lib/http.ts requireTripMember exactly. */
export const AUTHZ_CREW_HELPER_RE =
  /\bauthz\.(is_trip_crew|shares_accepted_trip|is_accepted_trip_member|accepted_trip_role|accepted_trip_ids)\s*\(/;

/**
 * public functions whose BODY reads trip_members with NO status gate, so any
 * policy calling them inherits the defect without ever naming the table.
 * CAPTURED from pg_proc on portava-ci 2026-09-07 (every public/authz function
 * whose prosrc mentions trip_members was read); recapture when functions
 * change. Deliberately NOT listed here because 2337 repointed them at
 * authz.is_trip_crew: public.is_accepted_trip_member, can_see_post,
 * can_post_to_trip, can_see_postcard.
 */
export const UNGATED_TRIP_MEMBERS_FUNCTIONS: ReadonlyArray<string> = [
  // EMPTY as of 2026-09-09, and that is the finished state, not a gap.
  //
  // It held `can_see_trip` (repaired by 2534, which routes it through
  // authz.is_trip_crew) and `shares_trip_with` (dropped by 2533). Both
  // migrations are now applied to portava-ci, and the live catalogue agrees:
  // `pg_trip_members_readers_snapshot()` returns exactly ONE row —
  // authz.is_trip_crew, mentions_role AND mentions_status, and in `authz`, not
  // `public`. compareUngatedFunctionList's `liveUngated` (public-schema, no
  // status gate) is therefore the empty set, which is what this list must now
  // equal. The live suite reported both entries stale by name and told us to
  // remove them; this is that removal.
  //
  // A NEW ungated reader repopulates this list through the `unlisted` half of
  // compareUngatedFunctionList — an empty list is not a disabled rule.
];

/** One row of public.pg_trip_members_readers_snapshot() (migration 2532). */
export interface TripMembersReaderRow {
  schema_name: string;
  function_name: string;
  mentions_role: boolean;
  mentions_status: boolean;
}

/**
 * The live set of `public` boolean functions that read trip_members without a
 * status gate, versus the captured list. Both differences are failures: a
 * function missing from the list is a reach the rule cannot see; a listed
 * function that is gone or gated is a stale entry that would keep excusing
 * its callers as "known open" forever.
 */
export function compareUngatedFunctionList(
  live: ReadonlyArray<TripMembersReaderRow>,
  // Takes the captured list for the same reason evaluatePolicySnapshot does: a
  // test of "2533 makes this entry stale" must be able to state the list that
  // held it, and the shipped list is now empty because 2533 landed.
  captured: ReadonlyArray<string> = UNGATED_TRIP_MEMBERS_FUNCTIONS,
): { unlisted: string[]; stale: string[] } {
  const liveUngated = new Set(
    live.filter((r) => r.schema_name === "public" && !r.mentions_status).map((r) => r.function_name),
  );
  const listed = new Set(captured);
  return {
    unlisted: [...liveUngated].filter((f) => !listed.has(f)).sort(),
    stale: [...listed].filter((f) => !liveUngated.has(f)).sort(),
  };
}
/**
 * The "reaches trip_members through one of these functions" matcher.
 *
 * TAKES THE LIST, and returns null for an EMPTY one. Both matter, and the
 * second is why this is a function with a parameter rather than the one-liner
 * it was. `new RegExp("\\b(?:public\\.)?()\\s*\\(")` — what the old form built
 * once the list emptied — has an empty alternation group, so it matches ANY
 * expression containing a `(`. Every policy in the database would have read as
 * `ungated_via_function` the moment 2533 and 2534 let the list shrink to
 * nothing: a guard that turns into a false-positive generator at exactly the
 * point its subject is fixed. The parameter is so a test can pass `[]` and
 * `["can_see_trip"]` without the module constant having to be either.
 */
export function ungatedFunctionPattern(fns: ReadonlyArray<string>): RegExp | null {
  if (fns.length === 0) return null;
  return new RegExp(`\\b(?:public\\.)?(${fns.join("|")})\\s*\\(`);
}

export type TripMembersVerdict =
  | { kind: "not_applicable" }
  | { kind: "gated_by_helper"; via: string }
  | { kind: "gated_inline" }
  | { kind: "ungated_direct" }
  | { kind: "ungated_via_function"; via: string };

export function tripMembersVerdict(row: PolicySnapshotRow): TripMembersVerdict {
  const expr = combinedExpr(row);
  if (TRIP_MEMBERS_TEXT_RE.test(expr)) {
    return ROLE_GATE_RE.test(expr) && STATUS_GATE_RE.test(expr) ? { kind: "gated_inline" } : { kind: "ungated_direct" };
  }
  const ungatedRe = ungatedFunctionPattern(UNGATED_TRIP_MEMBERS_FUNCTIONS);
  const fn = ungatedRe ? expr.match(ungatedRe) : null;
  if (fn) return { kind: "ungated_via_function", via: fn[1] };
  const helper = expr.match(AUTHZ_CREW_HELPER_RE);
  if (helper) return { kind: "gated_by_helper", via: `authz.${helper[1]}` };
  return { kind: "not_applicable" };
}

export interface ReviewedAllowlistEntry {
  key: string;
  reason: string;
  reviewedBy: string;
  date: string;
}
export interface KnownOpenEntry {
  key: string;
  /** What the rule reports for it today; the stale-entry check verifies this is still true. */
  kind: string;
  reason: string;
  since: string;
  /** The event that makes this entry stale. When it happens, the entry MUST be removed. */
  removeWhen: string;
}

/**
 * Policies that name trip_members and are CORRECT without a status gate.
 * Reviewed, not inherited.
 */
export const TRIP_MEMBERS_REVIEWED_ALLOWLIST: ReadonlyArray<ReviewedAllowlistEntry> = [
  {
    key: "trip_members::trip_members_insert",
    reason:
      "Policy ON the membership table itself; WITH CHECK gates on trips.owner_id, which governs who may CREATE a membership row. A status gate here would be circular (2337 header, 'FOUR are correct as written'). Clients hold no INSERT (4399), so the policy admits nobody: the API adds members, with their consent. Do not grant it back.",
    reviewedBy: "migration 2337 (lane 2337) / lane B5",
    date: "2026-09-07",
  },
  {
    key: "trip_members::trip_members_delete",
    reason:
      "Policy ON the membership table itself; USING gates on trips.owner_id, which governs who may REMOVE a membership row. Same reasoning as trip_members_insert.",
    reviewedBy: "migration 2337 (lane 2337) / lane B5",
    date: "2026-09-07",
  },
];

/**
 * Policies the rule reports as UNGATED that are known, recorded, and NOT yet
 * fixed. May only shrink. Adding a row here to make CI green is the one thing
 * this list exists to prevent — every row names the event that removes it.
 */
export const TRIP_MEMBERS_KNOWN_OPEN: ReadonlyArray<KnownOpenEntry> = [
  // EMPTY as of 2026-09-09. Every entry named the migration that would remove
  // it, and all of them landed on portava-ci:
  //
  //   highlights::highlights_select_active   2530 rewrote the trip_only branch
  //   the seventeen can_see_trip callers     2534 routed can_see_trip through
  //                                          authz.is_trip_crew
  //
  // The live suite reported them stale by name — "These TRIP_MEMBERS_KNOWN_OPEN
  // entries are FIXED (or gone) on this database" — which is the shrink-only
  // discipline working exactly as designed: an entry excuses a policy only for
  // as long as the policy is still broken, and the check fails until somebody
  // deletes the excuse.
  //
  // An entry is added back only by writing the reason and the removeWhen. A
  // policy that reaches trip_members ungated and is NOT listed here reports as
  // an offender, so an empty list is the strictest state, not the weakest.
];

/* ── Rule 2: FOR ALL without WITH CHECK ─────────────────────────────────────── */

export type ForAllVerdict =
  | "not_applicable"
  | "has_with_check"
  | "exempt_service_role_only"
  | "exempt_deny_all"
  | "exempt_service_predicate"
  | "reuses_using";

/**
 * A FOR ALL policy with no WITH CHECK reuses USING for INSERT/UPDATE. Three
 * shapes are exempt because reuse cannot widen them: TO service_role only
 * (bypasses RLS anyway), USING (false) (deny-all), and USING
 * (auth.role() = 'service_role') (service-only by predicate). Everything else
 * must be in the captured baseline.
 */
export function forAllWriteCheckVerdict(row: PolicySnapshotRow): ForAllVerdict {
  if (row.cmd !== "ALL") return "not_applicable";
  if (row.with_check != null) return "has_with_check";
  if (isServiceRoleOnly(row.roles)) return "exempt_service_role_only";
  const q = normalise(row.qual);
  if (q === "false" || q === "(false)") return "exempt_deny_all";
  if (q === "(auth.role()='service_role'::text)" || q === "auth.role()='service_role'::text") return "exempt_service_predicate";
  return "reuses_using";
}

/**
 * CAPTURED from portava-ci 2026-09-07: every FOR ALL policy for a non-service
 * role with no WITH CHECK whose USING is neither deny-all nor service-only.
 * NOT INDIVIDUALLY REVIEWED. Each entry carries exactly one fact: on this
 * policy, USING doubles as the write check. For most (`auth.uid() = user_id`)
 * that is the intended write predicate. For some it is visibly not —
 * trip_checklists::trip_checklists_members and
 * trip_checklist_items::trip_checklist_items_members are `USING
 * (can_see_trip(trip_id))`, so anyone who can SEE the trip (including any
 * viewer of a PUBLIC trip) can INSERT, UPDATE and DELETE its checklist rows.
 * That is reported, not excused, by being here.
 *
 * SHRINK-ONLY. A new FOR ALL policy without WITH CHECK fails the live guard;
 * an entry here that gains WITH CHECK fails the stale check until removed.
 */
export const FOR_ALL_WITHOUT_WITH_CHECK_BASELINE: ReadonlyArray<string> = [
  // THREE ENTRIES REMOVED 2026-09-09, for the reason this baseline is
  // shrink-only: the live suite reported them as no longer FOR ALL-without-
  // WITH CHECK and demanded their removal, and the live snapshot agrees.
  //
  //   trip_checklist_items::trip_checklist_items_members   now cmd=SELECT,
  //   trip_checklists::trip_checklists_members             USING can_see_trip(trip_id)
  //     — 2534 moved the write half onto the API's write rules, so neither is a
  //       FOR ALL policy any more and neither can reuse USING as its WITH CHECK.
  //   trip_reminders::trip_reminders_own                   GONE. 2535 replaced
  //     0079's FOR ALL-with-no-WITH-CHECK policy with four verb-scoped ones
  //     (the same supersession this PR records in audit:schema's allowlist).
  //
  // A baseline entry asserts "this policy still reuses its USING as its write
  // check". Leaving a fixed one keeps excusing the next policy that regresses
  // into the same shape.
  "buddy_availability_exceptions::bae_own_write",
  "buddy_services::bs_own_write",
  "compass_conversation_messages::compass_conversation_messages_owner",
  "compass_feedback::compass_feedback_owner",
  "compass_recent_context::compass_recent_context_owner",
  "compass_settings::compass_settings_owner",
  "event_cohosts::event_cohosts_host_write",
  "event_drafts::event_drafts_own",
  "event_media::event_media_uploader_write",
  "event_posts::event_posts_author_write",
  "event_reminders::event_reminders_own",
  "event_saves::event_saves_own",
  "event_share_links::event_share_links_creator_manage",
  "location_sessions::lsess_own",
  "location_snapshots::lsnap_own",
  "memories::memories_owner_all",
  "memory_items::memory_items_via_memory",
  "memory_likes::memory_likes_own",
  "memory_saves::memory_saves_own",
  "passport_memories::passport_memories_owner_all",
  "passport_visibility_preferences::passport_visibility_preferences_owner",
  "profile_emergency_contacts::pec_own",
  "rent_buddy_addons::rb_addon_own",
  "rent_buddy_applications::rb_apps_own",
  "rent_buddy_availability::rb_avail_own",
  "rent_buddy_match_preferences::rb_match_prefs_own",
  "rent_buddy_offers::rb_offers_buddy",
  "rent_buddy_package_stops::rb_pkg_stops_own",
  // rent_buddy_packages::rb_pkg_own is GONE: 4399 drops it. It read rent_buddy_profiles, which 4399 closes.
  "rent_buddy_profiles::rb_profiles_own",
  "rent_buddy_requests::rb_requests_own",
  "rent_buddy_safety_checkins::rb_checkin_own",
  "rent_buddy_saved::rb_saved_own",
  "rent_buddy_tips::rb_tips_own",
  "rent_buddy_training_checklist::rb_train_own",
  "rent_buddy_waitlist::rb_waitlist_own",
  "route_legs::route_legs_owner_all",
  "route_stops::route_stops_owner_all",
  "safe_return_sessions::srs_own",
  "stamp_admires::sa_admirer_write",
  "stamp_campaigns::stamp_campaigns_admin_all",
  "stamp_definitions::stamp_definitions_admin_all",
  "traveler_passports::traveler_passports_own",
  "trip_area_preferences::tap_own",
  "trip_budget::trip_budget_owner",
  "trip_crew_location_preferences::crew_prefs_self_write",
  "trip_crew_location_sessions::crew_sessions_self",
  "trip_destinations::trip_destinations_manage",
  // trip_invite_links::trip_invite_links_owner is GONE: 4396 drops it with every client right on the table.
  "trip_traveler_passports::trip_traveler_passports_own",
  "user_mutes::Users can manage their own mutes",
  "user_privacy_settings::Users can manage their own privacy settings",
  "user_restrictions::Users can manage their own restrictions",
  "user_saves::Users can manage their own saves",
  "user_stamp_showcase::uss_owner_all",
  "wishlist_places::Users manage own wishlist places",
];

/* ── Rule 3: array-column grants without a crew gate ───────────────────────── */

/** `auth.uid() = ANY (<column>)` — a column, not an ARRAY[...] literal. */
export const ARRAY_GRANT_RE = /auth\.uid\(\)\s*=\s*ANY\s*\(\s*(?!ARRAY\b)[A-Za-z_][A-Za-z0-9_.]*\s*\)/;

export type ArrayGrantVerdict = "not_applicable" | "array_grant_with_crew_gate" | "array_grant_ungated";

export function arrayGrantVerdict(row: PolicySnapshotRow): ArrayGrantVerdict {
  if (row.cmd !== "SELECT" && row.cmd !== "ALL") return "not_applicable";
  if (isServiceRoleOnly(row.roles)) return "not_applicable";
  const q = row.qual ?? "";
  if (!ARRAY_GRANT_RE.test(q)) return "not_applicable";
  return AUTHZ_CREW_HELPER_RE.test(q) ? "array_grant_with_crew_gate" : "array_grant_ungated";
}

export const ARRAY_GRANT_KNOWN_OPEN: ReadonlyArray<KnownOpenEntry> = [
  // EMPTY as of 2026-09-09. It held
  // trip_crew_location_sessions::crew_session_owner_select, whose USING was
  // `auth.uid() = ANY(allowed_member_ids)` with no membership, status or expiry
  // test — a stranger listed in the array read the session, and that branch
  // dominated crew_sessions_recipients_read completely. 2531 repaired it to
  // owner-only and is applied to portava-ci: the live policy now reads
  // `SELECT ... USING (auth.uid() = user_id)`, with no array grant at all
  // (measured off pg_policies_snapshot_v2). The live suite reported the entry
  // stale by name, exactly as its own removeWhen predicted.
  //
  // The gated array grant that remains — crew_sessions_recipients_read, with
  // `= ANY (allowed_member_ids)` AND authz.is_trip_crew(trip_id) AND a status
  // and expiry test — is array_grant_with_crew_gate, which is not an offence
  // and never needed an entry.
];

/* ── Evaluation ────────────────────────────────────────────────────────────── */

/**
 * Two policies that must be present in ANY snapshot of this database. If they
 * are missing the snapshot is not the database we think it is — wrong project,
 * empty result, truncated page — and every rule above would pass vacuously.
 */
export const SNAPSHOT_SENTINELS: ReadonlyArray<string> = [
  "trip_members::trip_members_insert",
  "trip_readiness_items::tri_member_read",
];

/** Throws unless the snapshot examined something real. Vacuity is failure. */
export function assertSnapshotExamined(rows: ReadonlyArray<PolicySnapshotRow>): void {
  if (rows.length === 0) {
    throw new Error("RLS policy snapshot returned ZERO policies. A check that examines nothing must fail, not pass.");
  }
  const keys = new Set(rows.map(policyKey));
  const missing = SNAPSHOT_SENTINELS.filter((k) => !keys.has(k));
  if (missing.length > 0) {
    throw new Error(
      `RLS policy snapshot is missing sentinel policies ${missing.join(", ")} — this is not the database these rules were written against (${rows.length} rows examined).`,
    );
  }
}

export interface PolicyShapeReport {
  examined: number;
  tripMembersOffenders: string[];
  tripMembersStaleKnownOpen: string[];
  tripMembersMissingReviewed: string[];
  forAllOffenders: string[];
  forAllStaleBaseline: string[];
  arrayGrantOffenders: string[];
  arrayGrantStaleKnownOpen: string[];
}

/**
 * The dispositions an evaluation runs against. Defaults to the module constants;
 * a caller may substitute its own.
 *
 * WHY THIS PARAMETER EXISTS. The mutation tests used to assert against whatever
 * the shipped lists happened to contain — "a NEW policy calling can_see_trip is
 * an offender" only holds while `can_see_trip` is in
 * UNGATED_TRIP_MEMBERS_FUNCTIONS, and "applying 2530 makes the highlights entry
 * STALE" only holds while that entry exists. Both were true when written and
 * both stopped being true on 2026-09-09, when 2530/2533/2534 reached portava-ci
 * and the shrink-only rule required the lists to empty. Five unit tests broke
 * for the RIGHT reason and could not be re-expressed, because the mechanism
 * they prove had no way to be handed a list.
 *
 * Coupling a guard's tests to the guard's current data makes the data
 * un-shrinkable. The rules are what deserve the tests; the lists are just
 * today's input.
 */
export interface PolicyDispositions {
  reviewed: ReadonlyArray<ReviewedAllowlistEntry>;
  tripMembersKnownOpen: ReadonlyArray<KnownOpenEntry>;
  arrayGrantKnownOpen: ReadonlyArray<KnownOpenEntry>;
  forAllBaseline: ReadonlyArray<string>;
}

export const SHIPPED_DISPOSITIONS: PolicyDispositions = {
  reviewed: TRIP_MEMBERS_REVIEWED_ALLOWLIST,
  tripMembersKnownOpen: TRIP_MEMBERS_KNOWN_OPEN,
  arrayGrantKnownOpen: ARRAY_GRANT_KNOWN_OPEN,
  forAllBaseline: FOR_ALL_WITHOUT_WITH_CHECK_BASELINE,
};

/** Pure. The live test feeds it pg_policies_snapshot_v2(); the unit test feeds it fixtures. */
export function evaluatePolicySnapshot(
  rows: ReadonlyArray<PolicySnapshotRow>,
  dispositions: PolicyDispositions = SHIPPED_DISPOSITIONS,
): PolicyShapeReport {
  const byKey = new Map(rows.map((r) => [policyKey(r), r] as const));
  const reviewed = new Set(dispositions.reviewed.map((e) => e.key));
  const tmKnown = new Map(dispositions.tripMembersKnownOpen.map((e) => [e.key, e] as const));
  const agKnown = new Map(dispositions.arrayGrantKnownOpen.map((e) => [e.key, e] as const));
  const baseline = new Set(dispositions.forAllBaseline);

  const tripMembersOffenders: string[] = [];
  const forAllOffenders: string[] = [];
  const arrayGrantOffenders: string[] = [];

  for (const r of rows) {
    const key = policyKey(r);
    const tm = tripMembersVerdict(r);
    if ((tm.kind === "ungated_direct" || tm.kind === "ungated_via_function") && !reviewed.has(key) && !tmKnown.has(key)) {
      tripMembersOffenders.push(`${key} [${tm.kind}${"via" in tm ? ` via ${tm.via}` : ""}]`);
    }
    if (forAllWriteCheckVerdict(r) === "reuses_using" && !baseline.has(key)) {
      forAllOffenders.push(`${key} USING ${r.qual}`);
    }
    if (arrayGrantVerdict(r) === "array_grant_ungated" && !agKnown.has(key)) {
      arrayGrantOffenders.push(key);
    }
  }

  const tripMembersStaleKnownOpen = dispositions.tripMembersKnownOpen.filter((e) => {
    const r = byKey.get(e.key);
    if (!r) return true; // policy gone: entry is stale
    return tripMembersVerdict(r).kind !== e.kind;
  }).map((e) => e.key);
  const tripMembersMissingReviewed = dispositions.reviewed.filter((e) => !byKey.has(e.key)).map((e) => e.key);
  const forAllStaleBaseline = dispositions.forAllBaseline.filter((k) => {
    const r = byKey.get(k);
    return !r || forAllWriteCheckVerdict(r) !== "reuses_using";
  });
  const arrayGrantStaleKnownOpen = dispositions.arrayGrantKnownOpen.filter((e) => {
    const r = byKey.get(e.key);
    return !r || arrayGrantVerdict(r) !== e.kind;
  }).map((e) => e.key);

  return {
    examined: rows.length,
    tripMembersOffenders: tripMembersOffenders.sort(),
    tripMembersStaleKnownOpen,
    tripMembersMissingReviewed,
    forAllOffenders: forAllOffenders.sort(),
    forAllStaleBaseline,
    arrayGrantOffenders: arrayGrantOffenders.sort(),
    arrayGrantStaleKnownOpen,
  };
}

/**
 * The disposition manifest the inverse auditor (`audit:live-unexplained`)
 * checks the live database against: RLS_DISPOSITIONS (the baseline's tables)
 * together with POST_BASELINE_RLS_DISPOSITIONS (tables the chain created after
 * the capture). The auditor read RLS_DISPOSITIONS alone, so a post-baseline
 * table was reported DISPOSITION_MISSING even when its disposition was written
 * down where this file says to write it (intel_state_snapshot_versions, run
 * 37608414616). A key in both maps is a defect, and the baseline entry wins
 * here; rlsDispositions.test.ts refuses the overlap outright.
 */
export function auditedRlsDispositions(): Record<string, RlsDisposition> {
  const out: Record<string, RlsDisposition> = {};
  for (const [t, d] of Object.entries(POST_BASELINE_RLS_DISPOSITIONS)) out[t] = d;
  return { ...out, ...RLS_DISPOSITIONS };
}
