-- 4399_client_database_access.sql (provisional number)
-- Clients keep only what the app reads directly. Everything else in schema public closes.
--
-- The API always uses the service role, so a right held by anon or authenticated matters only for
-- what somebody does through PostgREST, realtime or storage with the app's public key. Who may read
-- and write what is decided in the API's routes, so that is the only way in.
--
-- What the app (travel-buddy-standalone) reads directly, and all that stays, for signed-in people:
--   trips                 services/trips.ts getTrip
--   trip_members          services/trips.ts getTripMemberRole
--   profiles              SessionContext, settings, connected; services/follows.ts and map.ts
--   user_follows          services/follows.ts getMutualFollows
--   circles               services/circles.ts getMyCircles
--   rent_buddy_fee_rules, rent_buddy_packages    the two admin screens
-- It writes no table directly. anon keeps nothing. Each kept table keeps only the columns named by
-- those reads, and one restrictive policy that ties the row to the person. A visitor to a public
-- trip now gets no row here: GET /api/trips/:id answers with what the host shows visitors, and
-- leaves out notes, areas and people. A trips row cannot be shown in part by a policy.
--
-- Storage keeps its rules (a person writes in their own folder of post-media; the app sends files
-- through signed addresses and removes some itself). Two restrictive policies add that a banned or
-- suspended account neither adds nor removes files there, as the API already says.
--
-- Policies on the closed tables stay: without a right they admit nobody, and older checks name
-- them. Two change, because a policy runs with the reader's rights: profiles_select no longer reads
-- user_friendships, and rb_pkg_own, which read rent_buddy_profiles, goes.
--
-- App builds before this change ask in who-can-see-me.tsx for trips.destination and events.name.
-- Neither column exists, so nothing is lost; that screen now asks the API.
-- site_waitlist belongs to the public launch page, is made outside this repository and stays as it is.
--
-- New tables: postgres no longer hands clients every right on a table it creates in public.
-- supabase_admin's default cannot be changed by a migration, and functions are left alone (2973, 3985).
--
-- An object that is not named here and is open to a client stops the install and is named in the
-- error. Decide on it: add it to the list below, or to the kept ones with a policy.
-- No row is changed. sql/client-access-forged-rows.sql counts the rows that do not fit the API's rules.
-- Rights are catalog rows and lock no table; the policy changes at the end lock seven tables and
-- storage.objects until COMMIT. Safe to run again, and in either order with the server and with 4396.
-- Rollback: db/rollback/2026-12-18-4399-client-database-access-rollback.sql.
BEGIN;
SET LOCAL lock_timeout='3s';

DO $pre$
DECLARE bad text;
BEGIN
 -- The kept reads still need these permissive policies; the restrictive ones only narrow them.
 SELECT string_agg(w.t||'.'||w.p,', ') INTO bad FROM (VALUES ('trips','trips_select'),('trip_members','trip_members_select'),
   ('profiles','profiles_select'),('user_follows','user_follows_own_read'),('circles','circles_read'),
   ('rent_buddy_fee_rules','rb_fee_rules_read'),('rent_buddy_packages','rb_pkg_read')) w(t,p)
 WHERE NOT EXISTS(SELECT FROM pg_policy WHERE polrelid=to_regclass('public.'||w.t) AND polname=w.p AND polpermissive AND polcmd='r');
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4399): the app reads through missing policies %',bad; END IF;
 -- REVOKE reaches only what this role or the owner granted.
 SELECT string_agg(DISTINCT format('%s by %s',c.relname,a.grantor::regrole),', ') INTO bad
 FROM pg_class c, LATERAL (
   SELECT * FROM aclexplode(c.relacl) UNION ALL
   SELECT x.* FROM pg_attribute t, LATERAL aclexplode(t.attacl) x WHERE t.attrelid=c.oid
 ) a
 WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','m','f') AND a.grantor<>c.relowner
   AND (a.grantee=0 OR a.grantee IN ('anon'::regrole,'authenticated'::regrole))
   AND NOT EXISTS(SELECT FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e');
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4399): client rights were granted by another role: %',bad; END IF;
END $pre$;

-- Every table a client could reach on the release schema except the seven kept ones, then the views.
-- No comment inside the list: check:client-privilege-boundary reads it.
DO $close$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY[
   'activity_events','age_limit_audit_log','airport_fact_observations','airport_profiles','appeals',
   'availability_nudges','availability_windows','blocks','buddy_availability_exceptions',
   'buddy_booking_change_requests','buddy_booking_events','buddy_services','call_participants',
   'call_preferences','call_sessions','canonical_events','canonical_locations','circle_age_settings',
   'circle_audit_events','circle_checkins','circle_context_settings','circle_meeting_points',
   'circle_member_visibility_overrides','circle_memberships','circle_presence','circle_visibility_settings',
   'city_country_geocode_cache','city_timezones','close_friends','collection_items','collections',
   'compass_active_user_badges','compass_active_user_events','compass_active_user_scores',
   'compass_analytics','compass_analytics_events','compass_category_reputation','compass_city_confidence',
   'compass_city_models','compass_city_reputation','compass_conversation_messages','compass_conversations',
   'compass_eligibility_logs','compass_feed_cache','compass_feed_sections','compass_feedback',
   'compass_feedback_events','compass_frontload_rules','compass_graph_edges','compass_graph_nodes',
   'compass_intent_modes','compass_live_sessions','compass_media_preload_manifest',
   'compass_notification_decisions','compass_outcome_events','compass_preload_events',
   'compass_privacy_guard_logs','compass_recent_context','compass_recommendation_scores',
   'compass_safety_filter_logs','compass_sense_nudges','compass_sense_settings',
   'compass_served_recommendations','compass_settings','compass_user_context_snapshots',
   'compass_user_preferences','compass_user_profiles','content_distribution_stats','content_stamps',
   'content_trails','country_essentials','country_metadata','creator_activity_scores','daily_briefs',
   'delayed_post_location_events','destination_identities','discovery_place_reports',
   'discovery_place_saves','discovery_places','entry_requirements','event_activity_log',
   'event_agenda_items','event_attendee_states','event_attendees','event_cohosts','event_drafts',
   'event_invites','event_join_requests','event_media','event_passport_shares','event_posts',
   'event_reminders','event_reports','event_reviews','event_roles','event_rsvps','event_saves',
   'event_share_links','event_updates','event_waitlist','events','external_place_references',
   'feature_flags','freshness_policies','fsq_city_ingests','fsq_places','fx_rates','generated_visuals',
   'geo_zones','geofence_admin_settings','hashtag_reports','hashtag_usage','hashtags',
   'hidden_gem_contributions','hidden_gem_reports','hidden_gem_saves','hidden_gem_verifications',
   'hidden_gem_visits','hidden_gems','highlight_likes','highlight_replies','highlight_reports',
   'highlight_views','highlights','identity_verifications','intel_confirmations',
   'intel_contribution_consent','intel_observations','intel_presence_verifications',
   'layover_certified_computations','layover_events','layover_plan_stops','layover_recommendations',
   'layover_sessions','live_place_recap_chapters','live_place_recap_snapshots','live_place_recap_sources',
   'live_place_recap_versions','live_place_recaps','local_guide_contributions','local_guide_profiles',
   'location_preferences','location_sessions','location_snapshots','location_trust_events',
   'map_personal_protected_places','map_pins','media_asset_lifecycle_events','media_assets',
   'media_attachments','media_intent_signals','media_processing_attempts','media_ranking_snapshots',
   'meetup_invites','meetup_time_options','meetup_time_votes','meetups','memory_domain_events',
   'memory_relations','message_reports','message_requests','message_thread_members','message_threads',
   'message_translations','messages','moderation_actions','moderation_reports','neighborhood_areas',
   'notification_category_preferences','notification_devices','notification_preferences','notifications',
   'passport_contribution_events','passport_memories','passport_postcards','passport_stamps',
   'passport_stamps_gps','passport_travel_dna_prefs','passport_visibility_preferences','place_days',
   'place_image_reports','place_profiles','place_votes','places','plan_attendance_events','plan_checkins',
   'plan_editors','plan_geofences','post_hides','post_media','post_saves','posts','posts_comments',
   'posts_likes','price_baselines','profile_emergency_contacts','profile_privacy_settings','profile_views',
   'pulse_geo_tags','rank_events','ranking_config','ranking_debug_samples','rent_buddy_addons',
   'rent_buddy_admin_access_logs','rent_buddy_admin_actions','rent_buddy_admin_response_templates',
   'rent_buddy_applications','rent_buddy_availability','rent_buddy_beta_access','rent_buddy_booking_addons',
   'rent_buddy_booking_extensions','rent_buddy_bookings','rent_buddy_city_restrictions',
   'rent_buddy_city_rollouts','rent_buddy_disputes','rent_buddy_emergency_contacts_snapshot',
   'rent_buddy_global_controls','rent_buddy_launch_audit_logs','rent_buddy_launch_checklists',
   'rent_buddy_launch_controls','rent_buddy_marketplace_analytics_events','rent_buddy_match_preferences',
   'rent_buddy_match_scores','rent_buddy_offers','rent_buddy_package_stops','rent_buddy_policy_flags',
   'rent_buddy_pricing_rules','rent_buddy_profiles','rent_buddy_requests','rent_buddy_review_notes',
   'rent_buddy_reviews','rent_buddy_route_change_requests','rent_buddy_route_stops',
   'rent_buddy_safety_checkins','rent_buddy_safety_events','rent_buddy_saved','rent_buddy_search_events',
   'rent_buddy_support_reports','rent_buddy_tag_consents','rent_buddy_training_checklist',
   'rent_buddy_user_limits','rent_buddy_waitlist','report_evidence','reports','reviews',
   'route_flow_contribution_consent','route_legs','route_plan_members','route_plans','route_stops',
   'safe_return_contacts','safe_return_events','safe_return_live_shares','safe_return_sessions',
   'saved_messages','saved_places','shared_moment_audit_events','shared_moment_contributions',
   'shared_moment_memberships','shared_moment_suggestions','shared_moments','sources',
   'stamp_admin_audit_log','stamp_admires','stamp_artwork_definitions','stamp_artwork_versions',
   'stamp_award_events','stamp_campaigns','stamp_collection_items','stamp_collections','stamp_definitions',
   'stamp_generation_queue','stamp_progress','stamp_reconciliation_log','stories','story_reactions',
   'story_replies','story_views','tags','telegraph_chat_suggestions','thread_reports','trail_edges',
   'trail_follows','trails','traveler_passports','trip_activity_log','trip_area_preferences',
   'trip_autopilot_proposals','trip_autopilot_settings','trip_availability','trip_budget',
   'trip_checklist_items','trip_checklists','trip_commitment_recurrences','trip_commitments',
   'trip_crew_location_events','trip_crew_location_preferences','trip_crew_location_sessions',
   'trip_decision_tasks','trip_decisions','trip_destinations','trip_disruptions','trip_documents',
   'trip_goals','trip_invite_links','trip_join_requests','trip_legs','trip_meeting_checkpoint_participants',
   'trip_meeting_checkpoints','trip_notes','trip_outcomes','trip_plan_items','trip_plan_participants',
   'trip_presence','trip_proposal_votes','trip_proposals','trip_readiness_items','trip_readiness_snapshots',
   'trip_reminders','trip_reservation_events','trip_reservations','trip_risks','trip_saved_places',
   'trip_snapshots','trip_stages','trip_subgroup_members','trip_subgroups','trip_transport_policies',
   'trip_transport_segments','trip_traveler_passports','universal_stamp_catalog','user_account_states',
   'user_deletion_requests','user_friendships','user_hashtag_follows','user_interaction_cooldowns',
   'user_location_preferences','user_location_privacy','user_location_state','user_locations',
   'user_message_settings','user_mutes','user_preference_events','user_preference_profiles',
   'user_privacy_settings','user_recent_places','user_restrictions','user_saves','user_stamp_showcase',
   'user_stamps','user_trust_scores','viewer_creator_fatigue','wishlist_places',
   'buddy_availability','buddy_booking_checkins','buddy_booking_requests','buddy_bookings',
   'buddy_change_requests','buddy_disputes','buddy_favorites','buddy_profiles','buddy_reviews',
   'canonical_event_families','trip_presence_current'
 ] LOOP
   IF to_regclass('public.'||quote_ident(t)) IS NULL THEN
     RAISE NOTICE '4399: % is not in this database',t;
   ELSE
     EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated',t);
   END IF;
 END LOOP;
END $close$;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.trips, public.trip_members, public.profiles, public.user_follows, public.circles,
 public.rent_buddy_fee_rules, public.rent_buddy_packages FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, owner_id, title, destination_city, destination_country, neighborhoods, start_date, end_date, status,
 visibility, travel_style, open_to_meet, cover_url, cover_media_type, progress, trip_type, timezone, destination_lat,
 destination_lng, destination_place_id, trip_notes, show_on_profile, show_in_discovery, allow_friend_suggestions,
 allow_trip_crew_invites, allow_join_requests, show_exact_dates, show_destination_city, delayed_posting_default,
 precise_location_visible, plan_edit_permission, show_header_publicly) ON TABLE public.trips TO authenticated;
GRANT SELECT (trip_id, user_id, role) ON TABLE public.trip_members TO authenticated;
GRANT SELECT (id, handle, avatar_url, verified, current_city, is_private, role, account_status) ON TABLE public.profiles TO authenticated;
GRANT SELECT (follower_id, following_id, created_at) ON TABLE public.user_follows TO authenticated;
GRANT SELECT (id, name, owner_id) ON TABLE public.circles TO authenticated;
GRANT SELECT (buddy_level, traveler_service_fee_usd, traveler_service_fee_pct)
 ON TABLE public.rent_buddy_fee_rules TO authenticated;
DO $fee$ BEGIN -- 3601 adds this column, and the last capture of production does not have it
 IF EXISTS(SELECT FROM pg_attribute WHERE attrelid='public.rent_buddy_fee_rules'::regclass AND attname='platform_fee_basis_points' AND NOT attisdropped) THEN
   GRANT SELECT (platform_fee_basis_points) ON TABLE public.rent_buddy_fee_rules TO authenticated;
 END IF;
END $fee$;
GRANT SELECT (id, title, category, city, price_usd, max_group, duration_h, admin_review_status, created_at, buddy_id)
 ON TABLE public.rent_buddy_packages TO authenticated;

-- The server's own rule (lib/accountStateGate.ts): signed in, and no ban or suspension in force.
CREATE OR REPLACE FUNCTION authz.caller_in_good_standing() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog' AS $$
 SELECT auth.uid() IS NOT NULL AND NOT EXISTS(SELECT FROM public.user_account_states s WHERE s.user_id=auth.uid()
   AND s.state IN ('banned','suspended') AND (s.expires_at IS NULL OR s.expires_at>now()));
$$;
-- As lib/requireAdmin.ts asks.
CREATE OR REPLACE FUNCTION authz.caller_is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog' AS $$
 SELECT authz.caller_in_good_standing() AND EXISTS(SELECT FROM public.profiles p WHERE p.id=auth.uid() AND p.role='admin');
$$;
-- circle_memberships: user_id owns the circle, other_id is in it. The accept routes do not set status.
CREATE OR REPLACE FUNCTION authz.caller_in_circle_of(owner uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog' AS $$
 SELECT EXISTS(SELECT FROM public.circle_memberships m WHERE m.user_id=owner AND m.other_id=auth.uid());
$$;
REVOKE ALL ON FUNCTION authz.caller_in_good_standing(), authz.caller_is_admin(), authz.caller_in_circle_of(uuid)
 FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION authz.caller_in_good_standing(), authz.caller_is_admin(), authz.caller_in_circle_of(uuid)
 TO authenticated, service_role;

-- A restricted account still reads its own row: the app shows it its status.
ALTER POLICY profiles_select ON public.profiles USING (id=auth.uid());
DROP POLICY IF EXISTS profiles_client_scope ON public.profiles;
CREATE POLICY profiles_client_scope ON public.profiles AS RESTRICTIVE FOR SELECT TO anon, authenticated USING (id=auth.uid());
DROP POLICY IF EXISTS rb_pkg_own ON public.rent_buddy_packages;
DROP POLICY IF EXISTS trips_client_scope ON public.trips;
CREATE POLICY trips_client_scope ON public.trips AS RESTRICTIVE FOR SELECT TO anon, authenticated
 USING ((SELECT authz.caller_in_good_standing()) AND NOT public.viewer_is_blocked(owner_id)
   AND (owner_id=auth.uid() OR authz.is_trip_crew(id)));
DROP POLICY IF EXISTS trip_members_client_scope ON public.trip_members;
CREATE POLICY trip_members_client_scope ON public.trip_members AS RESTRICTIVE FOR SELECT TO anon, authenticated
 USING ((SELECT authz.caller_in_good_standing()) AND user_id=auth.uid());
DROP POLICY IF EXISTS user_follows_client_scope ON public.user_follows;
CREATE POLICY user_follows_client_scope ON public.user_follows AS RESTRICTIVE FOR SELECT TO anon, authenticated
 USING ((SELECT authz.caller_in_good_standing()) AND follower_id=auth.uid() AND NOT public.viewer_is_blocked(following_id));
DROP POLICY IF EXISTS circles_client_scope ON public.circles;
CREATE POLICY circles_client_scope ON public.circles AS RESTRICTIVE FOR SELECT TO anon, authenticated
 USING ((SELECT authz.caller_in_good_standing()) AND (owner_id=auth.uid()
   OR (authz.caller_in_circle_of(owner_id) AND NOT public.viewer_is_blocked(owner_id))));
DROP POLICY IF EXISTS rent_buddy_fee_rules_client_scope ON public.rent_buddy_fee_rules;
CREATE POLICY rent_buddy_fee_rules_client_scope ON public.rent_buddy_fee_rules AS RESTRICTIVE FOR SELECT TO anon, authenticated
 USING ((SELECT authz.caller_is_admin()));
DROP POLICY IF EXISTS rent_buddy_packages_client_scope ON public.rent_buddy_packages;
CREATE POLICY rent_buddy_packages_client_scope ON public.rent_buddy_packages AS RESTRICTIVE FOR SELECT TO anon, authenticated
 USING ((SELECT authz.caller_is_admin()));
DROP POLICY IF EXISTS client_files_good_standing_insert ON storage.objects;
CREATE POLICY client_files_good_standing_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK ((SELECT authz.caller_in_good_standing()));
DROP POLICY IF EXISTS client_files_good_standing_delete ON storage.objects;
CREATE POLICY client_files_good_standing_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
 USING ((SELECT authz.caller_in_good_standing()));

-- Postconditions: catalog reads only, so this block can be run alone at any later time. It runs
-- before COMMIT so that an object nobody decided on undoes the whole file.
DO $post$
DECLARE
 bad text;
 kept constant jsonb := '{
  "trips":"allow_friend_suggestions allow_join_requests allow_trip_crew_invites cover_media_type cover_url delayed_posting_default destination_city destination_country destination_lat destination_lng destination_place_id end_date id neighborhoods open_to_meet owner_id plan_edit_permission precise_location_visible progress show_destination_city show_exact_dates show_header_publicly show_in_discovery show_on_profile start_date status timezone title travel_style trip_notes trip_type visibility",
  "trip_members":"role trip_id user_id",
  "profiles":"account_status avatar_url current_city handle id is_private role verified",
  "user_follows":"created_at follower_id following_id",
  "circles":"id name owner_id",
  "rent_buddy_fee_rules":"buddy_level platform_fee_basis_points traveler_service_fee_pct traveler_service_fee_usd",
  "rent_buddy_packages":"admin_review_status buddy_id category city created_at duration_h id max_group price_usd title"}';
BEGIN
 -- By effect, so that a right reached through PUBLIC or another role counts too.
 SELECT string_agg(format('%s %s on %s',o.r,o.p,o.relname),', ' ORDER BY o.relname,o.r,o.p) INTO bad FROM (
   SELECT r,p,c.relname FROM pg_class c, unnest(ARRAY['anon','authenticated']) r,
     unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','m','f')
     AND CASE WHEN p IN ('DELETE','TRUNCATE','TRIGGER') THEN has_table_privilege(r,c.oid,p)
       ELSE has_any_column_privilege(r,c.oid,p) END
     AND NOT EXISTS(SELECT FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')
     AND NOT (r='authenticated' AND p='SELECT' AND kept ? c.relname)
     AND c.relname<>'site_waitlist'
 ) o;
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4399): undecided client rights, name each object in 4399: %',bad; END IF;

 SELECT string_agg(format('%s (%s)',k.key,g.cols),', ') INTO bad FROM jsonb_each_text(kept) k,
   LATERAL (SELECT coalesce(string_agg(a.attname::text,' ' ORDER BY a.attname::text COLLATE "C"),'') cols FROM pg_attribute a
     WHERE a.attrelid=to_regclass('public.'||k.key) AND a.attnum>0 AND NOT a.attisdropped
       AND has_column_privilege('authenticated',a.attrelid,a.attnum,'SELECT')) g
 WHERE g.cols<>CASE WHEN k.key<>'rent_buddy_fee_rules' OR EXISTS(SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.rent_buddy_fee_rules')
   AND attname='platform_fee_basis_points' AND NOT attisdropped) THEN k.value ELSE replace(k.value,'platform_fee_basis_points ','') END;
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4399): the app reads other columns than it needs: %',bad; END IF;

 -- One restrictive policy per kept table. A permissive policy added later cannot widen past it.
 SELECT string_agg(w.t||': '||coalesce(h.q,'none'),'; ') INTO bad FROM (VALUES
   ('trips','(( SELECT authz.caller_in_good_standing() AS caller_in_good_standing) AND (NOT viewer_is_blocked(owner_id)) AND ((owner_id = auth.uid()) OR authz.is_trip_crew(id)))'),
   ('trip_members','(( SELECT authz.caller_in_good_standing() AS caller_in_good_standing) AND (user_id = auth.uid()))'),
   ('profiles','(id = auth.uid())'),
   ('user_follows','(( SELECT authz.caller_in_good_standing() AS caller_in_good_standing) AND (follower_id = auth.uid()) AND (NOT viewer_is_blocked(following_id)))'),
   ('circles','(( SELECT authz.caller_in_good_standing() AS caller_in_good_standing) AND ((owner_id = auth.uid()) OR (authz.caller_in_circle_of(owner_id) AND (NOT viewer_is_blocked(owner_id)))))'),
   ('rent_buddy_fee_rules','( SELECT authz.caller_is_admin() AS caller_is_admin)'),
   ('rent_buddy_packages','( SELECT authz.caller_is_admin() AS caller_is_admin)')) w(t,q)
 LEFT JOIN LATERAL (SELECT replace(pg_get_expr(polqual,polrelid),'public.','') q FROM pg_policy
   WHERE polrelid=to_regclass('public.'||w.t) AND polname=w.t||'_client_scope' AND NOT polpermissive AND polcmd='r'
     AND polroles @> ARRAY['anon'::regrole::oid,'authenticated'::regrole::oid]) h ON true
 WHERE h.q IS DISTINCT FROM w.q;
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4399): rows are not held to the person: %',bad; END IF;
 -- These would need rights that are now closed, and every read would fail.
 IF EXISTS(SELECT FROM pg_policy WHERE polname='rb_pkg_own' AND polrelid=to_regclass('public.rent_buddy_packages')) OR NOT EXISTS(
   SELECT FROM pg_policy WHERE polrelid=to_regclass('public.profiles') AND polname='profiles_select' AND pg_get_expr(polqual,polrelid)='(id = auth.uid())') THEN
   RAISE EXCEPTION 'POSTCONDITION FAILED (4399): profiles_select or rb_pkg_own reads a closed table';
 END IF;

 IF (SELECT count(*) FROM pg_policy WHERE polrelid='storage.objects'::regclass AND NOT polpermissive AND polroles=ARRAY['authenticated'::regrole::oid]
   AND (polname,polcmd) IN (('client_files_good_standing_insert','a'),('client_files_good_standing_delete','d'))
   AND coalesce(pg_get_expr(polqual,polrelid),pg_get_expr(polwithcheck,polrelid))='( SELECT authz.caller_in_good_standing() AS caller_in_good_standing)')<>2 THEN
   RAISE EXCEPTION 'POSTCONDITION FAILED (4399): a banned or suspended account may write files';
 END IF;

 SELECT string_agg(p.oid::regprocedure::text,', ') INTO bad FROM pg_proc p
 WHERE p.oid IN (to_regprocedure('authz.caller_in_good_standing()'),to_regprocedure('authz.caller_is_admin()'),
     to_regprocedure('authz.caller_in_circle_of(uuid)'))
   AND (NOT p.prosecdef OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog'] OR has_function_privilege('anon',p.oid,'EXECUTE')
     OR NOT has_function_privilege('authenticated',p.oid,'EXECUTE'));
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4399): wrong owner rights, search path or grant on %',bad; END IF;

 IF EXISTS(SELECT FROM pg_default_acl d, LATERAL aclexplode(d.defaclacl) a WHERE d.defaclnamespace='public'::regnamespace
   AND d.defaclobjtype='r' AND d.defaclrole='postgres'::regrole AND (a.grantee=0 OR a.grantee IN ('anon'::regrole,'authenticated'::regrole))) THEN
   RAISE EXCEPTION 'POSTCONDITION FAILED (4399): a new table would open to clients by default';
 END IF;

 SELECT string_agg(c.relname||' '||p,', ') INTO bad FROM pg_class c, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p
 WHERE c.relnamespace='public'::regnamespace AND kept ? c.relname AND NOT has_table_privilege('service_role',c.oid,p);
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4399): the API lost %',bad; END IF;
 IF EXISTS(SELECT FROM pg_class WHERE relnamespace='public'::regnamespace AND kept ? relname AND NOT relrowsecurity) THEN
   RAISE EXCEPTION 'POSTCONDITION FAILED (4399): row security is off on a table the app reads';
 END IF;
END $post$;
COMMIT;
