-- PROPOSAL, not a migration. No number is claimed: the release assigns one, after 4403 and 4411. Nothing applies this
-- file except the database tests of these rulings.
--
-- What happens to the tables that a deletion leaves is a list of proposals (lib/deletion/proposals), and the owner says
-- yes to it group by group. This lets the deletion carry out the ones with a yes. It decides nothing: the server asks
-- for a table only once it has a yes (services/accountDeletion/approvedRulings.ts), and until then no row changes.
--
-- 1. account_table_rulings() is the list: for each table what is done to the rows of the person, and the digest of
--    exactly that. It is part of a function and not a table, so that no later write can change it. Another list needs
--    another migration, and a review sees the list beside the code that acts on it. The server never sends steps. It
--    sends the digest it has a yes for, and another one is refused.
-- 2. account_table_rulings_ready() is asked before the claim. It says no when a digest differs, when a table or a column
--    is gone or has another type, or when a trigger of the table refuses that change every time.
-- 3. apply_account_table_ruling() changes the rows of ONE table for ONE person, a number of rows at a time, and only
--    inside the claimed deletion of that person. It runs as the owner of the tables, because the server may not write
--    to many of them. No name in a statement comes from the caller.
-- 4. refuse_identity_deletion_while_number_held asks the last questions about Trail payments once more, for the numbers
--    that stand in for the person by then.
--
-- A table that refuses a change by a trigger is not talked out of it. Only the door that such a trigger has itself, for
-- a declared erasure (portava.erasure_in_progress), is opened, for that one statement. Six tables of the list refuse and
-- have no door. They wait for account_table_doors.sql, and until it is applied the answer for them is no.
--
-- One thing changes at once, also without a yes: a column that needs a person today, and that a step of the list
-- empties, does not need one any more. No key changes. As long as nothing empties it, its rows go with the account as
-- before.
--
-- What stands between the two marks is written by src/scripts/renderTableRulings.ts --write. Everything else is written
-- here. Applying the file again replaces the list. Rollback: account_table_rulings.rollback.sql
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $guard$ BEGIN
  IF to_regprocedure('public.account_deletion_checks_ready()') IS NULL OR to_regprocedure('public.account_trail_payment_open(uuid)') IS NULL
    OR to_regprocedure('public.prepare_account_auth_deletion(uuid,uuid,uuid,uuid,jsonb,jsonb,text,text)') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (account_table_rulings): 4043 and 4403 are not applied'; END IF;
END $guard$;

-- ── 1. What may be done ──────────────────────────────────────────────────────
-- One random number stands in for a person in rows that have to stay: one for each table, or one for all the tables whose
-- steps have the same word (`number`), because they are compared with each other. It has to be the same in every call and
-- every attempt. It goes with the profile, so once the deletion is done only the rows themselves have it.
CREATE TABLE IF NOT EXISTS public.account_table_ruling_numbers (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  used_for text NOT NULL,
  number uuid NOT NULL DEFAULT gen_random_uuid(),
  PRIMARY KEY (user_id,used_for)
);
-- The statement that is being carried out: whose, on which table, and with which number. A door of account_table_doors.sql
-- opens for this row alone. Only the owner of these functions can write it, and it is gone again before the call ends, so
-- nobody else ever sees one. A setting would not do: the server can set those itself.
CREATE TABLE IF NOT EXISTS public.account_table_ruling_now (
  user_id uuid PRIMARY KEY,
  table_name text NOT NULL,
  number uuid
);
-- The columns that this file allowed to be empty. The rollback takes back exactly these.
CREATE TABLE IF NOT EXISTS public.account_table_ruling_opened_columns (
  table_name text NOT NULL,
  column_name text NOT NULL,
  PRIMARY KEY (table_name,column_name)
);
ALTER TABLE public.account_table_ruling_numbers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_table_ruling_now ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_table_ruling_opened_columns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_table_ruling_numbers,public.account_table_ruling_now,public.account_table_ruling_opened_columns FROM PUBLIC,anon,authenticated,service_role;

-- @@ rendered list: begin
CREATE OR REPLACE FUNCTION public.account_table_rulings() RETURNS TABLE(table_name text, digest text, steps jsonb)
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $fn$
  SELECT r.key, r.value->>'digest', r.value->'steps' FROM pg_catalog.jsonb_each($list${
"activity_events":{"digest":"ac1d3831c9678487bc22d957bb3963c2567f14e9e98c2a592a0108f07cdcd41f","steps":[{"act":"delete","column":"actor_id"},{"act":"delete","column":"source_id"},{"act":"delete","column":"metadata","inside":true}]},
"admin_access_log":{"digest":"65a73d8d9d3d88029c76441d744f7bd0d18145a44837c5f17add8d44bb132192","steps":[{"act":"replace","column":"record_id"},{"act":"clear","column":"admin_id"}]},
"age_limit_audit_log":{"digest":"467ab0e683e84be10defc5e10871c89f67478d6e926a53befd25979949d90392","steps":[{"act":"replace","column":"target_id"}]},
"buddy_booking_change_requests":{"digest":"948cb1aacc619ddfcf6f619a7d268b9c59ee7d51903e3c3bd06547e4e0c1b7ed","steps":[{"act":"clear","column":"requested_by","empty":["reason"]},{"act":"clear","column":"responded_by","empty":["response_note"]}]},
"buddy_booking_events":{"digest":"d19b25ba81f699cea7c1af2fe61eefb05ed68a1c9be4ceab0490f7c8f0f38bff","steps":[{"act":"clear","column":"actor_user_id","empty":["metadata"],"only":{"column":"event","in":["cancelled_by_traveler","cancelled_by_buddy","declined","changes_suggested","change_request_approved","change_request_declined","off_app_solicitation_warning"]}}]},
"canonical_events":{"digest":"a944cef81501c8e76c7395abc41a745ce3c4500aed7b6348210ce852690e6f4c","steps":[{"act":"delete","column":"actor_id","alone":[{"table":"intel_attributions","key":"outcome_event_id","by":"actor_id"}]},{"act":"clear","column":"actor_id","empty":["subject_kind","subject_id","payload"]},{"act":"delete","column":"subject_id"},{"act":"delete","column":"payload","inside":true}]},
"circle_audit_events":{"digest":"6f28556b72bab971a4e7ebb1cff145c4c0bdd59f4ffc8ef1ed49ed718dff1bf3","steps":[{"act":"delete","column":"actor_user_id","only":{"column":"event_type","in":["sharing_enabled","sharing_disabled","visibility_mode_changed","presence_paused","presence_resumed","checkin_created","consent_accepted","host_changed_meeting_point"]}}]},
"circle_meeting_points":{"digest":"db293d91fa8b3382ecc7976726c6a5db3de45acea46024ce61a91c40e4decce3","steps":[{"act":"delete","column":"host_user_id","only":{"column":"is_active","in":["false"]}},{"act":"delete","column":"host_user_id","alone":[{"table":"trip_members","key":"trip_id","by":"user_id","of":"context_id"},{"table":"trips","key":"id","by":"owner_id","of":"context_id"},{"table":"event_rsvps","key":"event_id","by":"user_id","of":"context_id"},{"table":"event_roles","key":"event_id","by":"user_id","of":"context_id"},{"table":"events","key":"id","by":"host_id","of":"context_id"}]},{"act":"clear","column":"host_user_id"}]},
"circles":{"digest":"da4b2d62266cc714289d326229cbb3eec6b0554b8c22ae9b1117f8cc45b98b34","steps":[{"act":"delete","column":"owner_id","alone":[{"table":"circle_memberships","key":"user_id","by":"other_id","of":"owner_id"}]},{"act":"clear","column":"owner_id","empty":["description","cover_image_url","city","visibility"]}]},
"collection_items":{"digest":"25e54d38871a8de3a9d7fc215627f12683245d68efa515e832dab1f8bf69d085","steps":[{"act":"delete","column":"entity_id"}]},
"compass_abuse_flags":{"digest":"5a0db2c2bd409f66c5e651a18f0f842c75409e1defbb18639853b5750823a429","steps":[{"act":"take out","column":"involved_users","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}},{"act":"delete","column":"involved_users","alone":[{"table":"compass_abuse_flags","key":"id","by":"involved_users"}]},{"act":"take out","column":"involved_users"}]},
"compass_admin_actions":{"digest":"a842af23950b0d69f09fe48bb005a13919fa8de4f0b2aba8beb9e06a35e1154b","steps":[{"act":"clear","column":"target_id"}]},
"compass_analytics_events":{"digest":"f16122c26c542fecb4c2bedb17a097d611f1338f914a181d7e21efcd81af7f42","steps":[{"act":"delete","column":"item_id"}]},
"compass_conversation_messages":{"digest":"ee0aa88816ab974e16faf60d347ad7b963d7741277975f11251b264004dbaae4","steps":[{"act":"clear","column":"payload","inside":true},{"act":"clear","column":"payload","inside":true,"through":{"table":"messages","key":"id","by":"sender_id"}},{"act":"clear","column":"payload","inside":true,"through":{"table":"memories","key":"id","by":"owner_id"}}]},
"compass_eligibility_logs":{"digest":"a32e827c4d7669480ed3037c53ab5ebe32f7390c344640cfc1e80af1d927f508","steps":[{"act":"delete","column":"author_id"}]},
"compass_feed_cache":{"digest":"42150d45258c6d23e1d661e446f5ed5890511c9d44be6b6e70f051daf1b09340","steps":[{"act":"delete","column":"payload","inside":true},{"act":"delete","column":"payload","inside":true,"through":{"table":"notifications","key":"id","by":"actor_id"}},{"act":"delete","column":"payload","inside":true,"through":{"table":"events","key":"id","by":"host_id"}}]},
"compass_feedback":{"digest":"14866d285488244738a35621669775b03932fd5ae4e0348e1c0990005b689bec","steps":[{"act":"clear","column":"user_id","empty":["recommendation_id"],"only":{"column":"action","in":["report"]}},{"act":"delete","column":"item_id","only":{"column":"action","in":["not_now","not_interested","more_like_this","hide","wrong_city","already_went","not_safe","wrong_vibe","too_expensive"]}},{"act":"delete","column":"item_id","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"},"only":{"column":"action","in":["not_now","not_interested","more_like_this","hide","wrong_city","already_went","not_safe","wrong_vibe","too_expensive"]}},{"act":"replace","column":"item_id","empty":["recommendation_id"],"only":{"column":"action","in":["report"]}},{"act":"replace","column":"item_id","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"},"empty":["recommendation_id"],"only":{"column":"action","in":["report"]}},{"act":"replace","column":"metadata","inside":true}]},
"compass_feedback_events":{"digest":"7324a7b73a51511512dcb80f2102a858876d8d462384d4a2d8959872c2c29f52","steps":[{"act":"delete","column":"item_id"},{"act":"delete","column":"item_id","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}},{"act":"replace","column":"metadata","inside":true},{"act":"replace","column":"metadata","inside":true,"through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}}]},
"compass_graph_edges":{"digest":"7f17ae234e9a758127d853fdcf80c8a25e991cd853d474668cb978d82a8cb22f","steps":[{"act":"delete","column":"src_key"},{"act":"delete","column":"dst_key"}]},
"compass_graph_nodes":{"digest":"4e4cbd2f9cad44a0978b4bbc1b1fb0877f251c5cceb5a0db0a24affd56b95f08","steps":[{"act":"delete","column":"node_key"}]},
"compass_memories":{"digest":"e8a6c3fa747face07b43696531345c07f4fe7d78dc6c0e5049adaf3cd09580ff","steps":[{"act":"replace","column":"circle_owner_id"}]},
"compass_outcome_events":{"digest":"8924224a1bc5a5bd69982b5ef36051c8112075498ebac07b87dd95c67c9d19e0","steps":[{"act":"delete","column":"item_id"}]},
"compass_recent_context":{"digest":"c1ff20f80fc56bb6e528e08fcaa3a3536daba998c2afc6769fb2897a6c390875","steps":[{"act":"replace","column":"signals","inside":true},{"act":"replace","column":"signals","inside":true,"through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}}]},
"compass_recommendation_scores":{"digest":"65db0bbe088fc59a75b809f28783147116176a25c5396fc2718b1fd2b8735d7e","steps":[{"act":"delete","column":"item_id"}]},
"compass_safety_filter_logs":{"digest":"ccb00cbe5e628c956e3904ec0171cca50c76ae37d6922b84e86618dc361815f1","steps":[{"act":"delete","column":"author_id"},{"act":"delete","column":"author_id","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}}]},
"compass_served_recommendations":{"digest":"855cb2efc6f1529e611e648a8fa7736c75d47be1027bdabe3dbcc81d03a871ca","steps":[{"act":"delete","column":"item_id"}]},
"compass_user_preferences":{"digest":"59a6bae8d42a482472b10bb1ea1dc8cc1cb35feb90548a8ff78a700c5dffa4d9","steps":[{"act":"take out","column":"ignored_item_ids"},{"act":"take out","column":"ignored_item_ids","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}}]},
"content_distribution_stats":{"digest":"61fe1a7a19377766cd722e7ca425571c2f37536dc0c4ab29ae15ac1eda6d5d75","steps":[{"act":"delete","column":"item_id"},{"act":"delete","column":"item_id","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}}]},
"content_stamps":{"digest":"26b82db291ae8e10185f44bfcabb67418c0612fe22f90b102fbb5799537a11d5","steps":[{"act":"delete","column":"entity_id"}]},
"content_translations":{"digest":"edee301bb6f24fb4fdf598dc1d18aec39d848e8776fd78990da2bd078d82d301","steps":[{"act":"delete","column":"entity_id","through":{"table":"posts","key":"id","by":"author_id"}},{"act":"delete","column":"entity_id","through":{"table":"posts_comments","key":"id","by":"user_id"}},{"act":"delete","column":"entity_id","through":{"table":"events","key":"id","by":"host_id"}},{"act":"delete","column":"entity_id","through":{"table":"trips","key":"id","by":"owner_id"}},{"act":"delete","column":"entity_id"}]},
"conversation_action_refs":{"digest":"467e639472e3573ef96d5c52d7ec49e3d4334b42f9ee149b4b7f1689cafa788e","steps":[{"act":"delete","column":"created_by"}]},
"discovery_menu_visits":{"digest":"22a1d941acdf3e3962fcc079e797d760ebe79fd664db5eceb2836f87c3e06a8b","steps":[{"act":"replace","column":"terms","inside":true}]},
"discovery_places":{"digest":"c627694bcff4f6dba6568c7b7d3a14c24525f7ba47d17d1d1bde975960919a0b","steps":[{"act":"clear","column":"submitted_by","empty":["photos"]}]},
"entry_requirements":{"digest":"8d05f07ff6bfd15d5d418b156bf0551a4391165c8b954f2387af6582e55854f9","steps":[{"act":"clear","column":"verified_by"}]},
"event_activity_log":{"digest":"29ea1eeab69eefcf66488bb6cfc27f0d7bede79a382daafd6cbcbecdf21c3903","steps":[{"act":"replace","column":"metadata","inside":true}]},
"event_menu_contexts":{"digest":"97b35845c8ab347205ad4e2e9ed958a4e7451f3268a0ed84018af996e3f0c4c8","steps":[{"act":"delete","column":"viewer"}]},
"event_menu_legacy_actions":{"digest":"a2a6b13a421b18c88d26e439e94fc06ceb1eacc2a4be02172e610e04376958a6","steps":[{"act":"delete","column":"response","through":{"table":"event_menu_legacy_responses","key":"id","by":"viewer"}}]},
"event_menu_legacy_responses":{"digest":"2f39a5deab5a3fbf543f10d8e2c7245184398852164dd7d78ee0d6a928d4ebba","steps":[{"act":"delete","column":"viewer"},{"act":"replace","column":"source_bindings","inside":true}]},
"event_menu_source_terms":{"digest":"d5fa68cc49d498bfd64ada4990263413379e3b82f27d92d04109aa44cef0d85e","steps":[{"act":"clear","column":"reviewed_creator","empty":["creator_review_revision"]}]},
"event_reports":{"digest":"6088c272e0b91c04be6d339d7a96c79a5aa4c3a89866466ecd38e06a1084987c","steps":[{"act":"clear","column":"target_user_id"},{"act":"clear","column":"reporter_id"}]},
"event_reviews":{"digest":"8f0ce9bf621d762c8f4c6628ad010e9bc5098ff5dfdeedc8600288f6d59aa7e8","steps":[{"act":"clear","column":"reviewer_id","empty":["body"]}]},
"event_trips_group_reviews":{"digest":"ab260c9929adfaba18b745d11d928cbce3b87f3af77439dd156863640e8cb0c2","steps":[{"act":"delete","column":"scenario","inside":true}]},
"events":{"digest":"f10bc48c982b80f9fcc49ef42582de653df932f5a5662ddb3f3988b6e5c11d60","steps":[{"act":"delete","column":"host_id","alone":[{"table":"event_rsvps","key":"event_id","by":"user_id"},{"table":"event_attendees","key":"event_id","by":"user_id"},{"table":"event_attendee_states","key":"event_id","by":"user_id"},{"table":"event_waitlist","key":"event_id","by":"user_id"},{"table":"event_join_requests","key":"event_id","by":"user_id"},{"table":"event_roles","key":"event_id","by":"user_id"},{"table":"event_cohosts","key":"event_id","by":"user_id"},{"table":"event_updates","key":"event_id","by":"author_id"},{"table":"event_posts","key":"event_id","by":"author_id"},{"table":"event_media","key":"event_id","by":"uploader_id"},{"table":"event_agenda_items","key":"event_id","by":"added_by"},{"table":"event_reviews","key":"event_id","by":"reviewer_id"},{"table":"event_reports","key":"event_id","by":"reporter_id"},{"table":"reports","key":"target_id","by":"reporter_id"},{"table":"moderation_reports","key":"subject_id","by":"reporter_id"},{"table":"message_thread_members","key":"thread_id","by":"user_id","of":"chat_thread_id"}]},{"act":"clear","column":"cover_url","inside":true,"empty":["cover_media_type","cover_image_width","cover_image_height"]},{"act":"clear","column":"circle_id"}]},
"external_place_references":{"digest":"96266e8b37b70835d520c94978cc9b6205811445f19253b5024aebb525f205b4","steps":[{"act":"delete","column":"provider_place_id","prefix":"post:","through":{"table":"posts","key":"id","by":"author_id"}}]},
"feature_flag_audit_log":{"digest":"f90313f7f4e739fd0f006306b237ed4c1baaab0b2f26d09db16a29e15251690f","steps":[{"act":"replace","column":"old_metadata","inside":true},{"act":"replace","column":"new_metadata","inside":true}]},
"feature_flags":{"digest":"13866a2e936f33315240889132e9833074f0b098546f8e6143920b6cec8c01ec","steps":[{"act":"replace","column":"metadata","inside":true}]},
"friend_requests":{"digest":"a2e77f5241cbed2ec2996b02e61bdc5e3f602f758d1326479fdb9b38f7d593a6","steps":[{"act":"delete","column":"requester_id"},{"act":"delete","column":"recipient_id"}]},
"generated_visuals":{"digest":"d0b1c7517b4c7151f4c9a8bd0b63152d4cf34f3c85e59b870405d92510b2c507","steps":[{"act":"clear","column":"owner_user_id","empty":["input_snapshot","final_prompt"],"only":{"column":"entity_type","in":["event","trip"]}},{"act":"clear","column":"owner_user_id"},{"act":"clear","column":"verified_by"},{"act":"clear","column":"source_image_url","inside":true,"empty":["source_url"]},{"act":"replace","column":"moderation_details","inside":true}]},
"hashtag_reports":{"digest":"dae3d5f98a34e09a0e81e09dac5218fb207e1e958f22ec044215e4cb123a3a77","steps":[{"act":"clear","column":"reporter_id"}]},
"hidden_gem_reports":{"digest":"54b20cad392f7494511a0347e7c17ff1a844b7d53813bf5e2ae4992fe8b5e6c5","steps":[{"act":"clear","column":"reporter_id"}]},
"hidden_gem_verifications":{"digest":"87d348c5204ed6d41278c52c6ffd3632ac7ea7e7ac4acc9cd1c4c7ea2acde9ad","steps":[{"act":"clear","column":"user_id","only":{"column":"method","in":["guide","admin"]}}]},
"highlight_reports":{"digest":"c9805c74f92129fbb2ad6b2afeffabaa03d067712a7075a44f64a988d474f7de","steps":[{"act":"clear","column":"reporter_id"}]},
"highlight_resurfacing_preferences":{"digest":"5aa8d4262494e32fa6f1f9ee5fb9a39de36ae057000e44978855e4890db08f46","steps":[{"act":"delete","column":"subject_id"}]},
"highlight_revocation_log":{"digest":"b3f9372e1b97f491221045de9bdaf709a30d9aeb349cfc6d330de5903a00685c","steps":[{"act":"clear","column":"actor_id"}]},
"input_outcome_counters":{"digest":"d63dbd9da65b90e490103a0fa8c8928c5cc9672c70bd23ab57d5eff085a393a8","steps":[{"act":"delete","column":"entity_id","only":{"column":"entity_type","in":["user","buddy"]}},{"act":"delete","column":"entity_id","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"},"only":{"column":"entity_type","in":["buddy"]}}]},
"input_selection_history":{"digest":"bc32f053699b730eb484c827c503c28dc2e67c48f822cff251df081eed5be162","steps":[{"act":"delete","column":"entity_id"}]},
"intel_claim_reviews":{"digest":"23dbb25c0f3b42ef7192b7707f0e31c8820af31a4377ea18252a32e34d0eeefd","steps":[{"act":"clear","column":"reviewer_id"}]},
"intel_live_promoted_scopes":{"digest":"20c1327311fc9f7fb5890e87e6463b7177161a9a7c9e2a78eb2729912f3f1e73","steps":[{"act":"clear","column":"promoted_by"},{"act":"clear","column":"withdrawn_by"}]},
"intel_mission_candidates":{"digest":"93b7707ca28b990701fb14ddd85255450e174a78e0acfc79f9d9905b88dd2b38","steps":[{"act":"delete","column":"id","through":{"table":"media_view_requests","key":"mission_candidate_id","by":"requester_id"},"only":{"column":"status","in":["candidate","dispatched","declined","expired","aborted"]}}]},
"layover_crew_plan_branches":{"digest":"85e5948a5df0e8a2dac08b43ceff83f5dc4eb721126ef0676f3eed76ce38f801","steps":[{"act":"delete","column":"member_user_ids"}]},
"layover_external_events":{"digest":"9c6c8ae22764b701b588b223268c8ab952af83c52bf61a971c0f5a1b40c42fa7","steps":[{"act":"replace","column":"subject_refs","inside":true},{"act":"replace","column":"payload","inside":true}]},
"layover_place_dwell":{"digest":"a88b4fdad307954e08d041b1698115557fbc27f8f0b3a66dae1b75b223bd3c3a","steps":[{"act":"clear","column":"stated_by"}]},
"live_place_recap_chapters":{"digest":"77477a8bdfdd42664beb6da4a404d9e80774772f9eead769baa5d56ac37fc823","steps":[{"act":"delete","column":"version_id","through":{"table":"live_place_recap_sources","key":"version_id","by":"contributor_id"}}]},
"live_place_recap_snapshots":{"digest":"054a5cee2123c888313cb15ba0517ac72a31cfe12ef12c4474dcc5936bb06cf9","steps":[{"act":"delete","column":"source_id","through":{"table":"live_place_recap_sources","key":"source_id","by":"contributor_id"}},{"act":"delete","column":"payload","inside":true}]},
"live_place_recap_sources":{"digest":"a0cfde87e20204ad904b910348cf183dbbf65f27421c3f6ca9fcc33f904e4168","steps":[{"act":"delete","column":"contributor_id"}]},
"live_place_recaps":{"digest":"28caef74c1a99a1fc6ed19ade8a8188ba6cc6f5135643927e52022456b22bb54","steps":[{"act":"delete","column":"moment_id","through":{"table":"shared_moments","key":"id","by":"owner_id"}},{"act":"delete","column":"owner_id","only":{"column":"status","in":["draft","reviewed","archived","removed"]}}]},
"locate_friends_audit":{"digest":"427f2cd0481ece802e03e9e305ff1cd804aa7abfe505c2e1e54ad38c39793bb2","steps":[{"act":"delete","column":"actor_id"}]},
"locate_friends_members":{"digest":"fc2e7828baef9c4637d1c27db68cc473e5fef45d93e2832833fb8e6d0298129f","steps":[{"act":"delete","column":"user_id"}]},
"locate_friends_positions":{"digest":"ff209d276b8f55b285a52bd669520d9dc42d1ac860029e6723ab63b882e3a38a","steps":[{"act":"delete","column":"user_id"}]},
"locate_friends_sessions":{"digest":"422d6c29868c750bf4516d020907021df07a4395ba5f081b6ac4732ab2693d87","steps":[{"act":"delete","column":"created_by","alone":[{"table":"locate_friends_members","key":"session_id","by":"user_id"}]},{"act":"clear","column":"created_by","empty":["label"]}]},
"location_trust_events":{"digest":"ceed51fa511758aea4868ff0d1f01c562c54d0f94d31cb4a514c19e83af7fb57","steps":[{"act":"clear","column":"reviewed_by"}]},
"map_telemetry_drops":{"digest":"b86d0dc7989f410cdd170b17e88c319fee20179dbe7363a7fb7c5ddfa082875d","steps":[{"act":"delete","column":"viewer_id"}]},
"map_telemetry_events":{"digest":"cc86e71450c7c8361bddda4a9401d3e75b7ddeff9f322b5dedd2c96ccbc5560c","steps":[{"act":"delete","column":"viewer_id"}]},
"media_asset_lifecycle_events":{"digest":"10c7ad09a562d098e2bfacc361eb334842e223651b90b03ee90da44fa4443dbc","steps":[{"act":"clear","column":"actor_user_id"}]},
"media_ranking_snapshots":{"digest":"ed67880fe1d25ef2bee3c2fc34731715fd4e62b07de8a242efe7d626db3dac8c","steps":[{"act":"delete","column":"viewer_id"}]},
"media_stamp_reactions":{"digest":"9b3f0c0d503e15f572f37978053028cd474dc49e43804f4da2e3f4ae715cd3ef","steps":[{"act":"delete","column":"user_id"}]},
"meetups":{"digest":"21d372b75a3f7377460b9a69f58e692d78c02405512e9c9560f30899b946387b","steps":[{"act":"delete","column":"creator_id","alone":[{"table":"meetup_invites","key":"meetup_id","by":"user_id"},{"table":"trip_members","key":"trip_id","by":"user_id","of":"trip_id"},{"table":"trips","key":"id","by":"owner_id","of":"trip_id"},{"table":"profiles","key":"id","by":"id","of":"circle_owner_id"}]}]},
"memories":{"digest":"9bdc6a47b7323ef9da0fd4a450d64769188eddc873696078a0b13b4547929c26","steps":[{"act":"take out","column":"allowed_user_ids"},{"act":"take out","column":"hidden_user_ids"}]},
"memory_command_audit":{"digest":"7abcc236cc8f1f704c144a3edccda68777c8eb526401d47b7c3f40cae7d3f535","steps":[{"act":"replace","column":"actor_user_id","empty":["idempotency_key"],"only":{"column":"reason","in":["MEMORY_AUTH_NOT_OWNER","MEMORY_AUTH_NOT_PARTICIPANT","MEMORY_AUTH_NOT_MODERATOR","MEMORY_AUTH_BLOCKED","HIGHLIGHT_AUTH_NOT_OWNER"]}},{"act":"delete","column":"actor_user_id"},{"act":"delete","column":"policy_owner_id"}]},
"memory_command_receipts":{"digest":"8037eabc3a35cc76e6d8715196ac25bc4663e4f148ff8f00e2fb03616ba44481","steps":[{"act":"replace","column":"result_json","inside":true},{"act":"replace","column":"policy_intent","inside":true}]},
"memory_domain_events":{"digest":"5709bf59ada1113b6c06774b91eff77d42a65b4a36b2121149070269888a993f","steps":[{"act":"delete","column":"actor_user_id"},{"act":"delete","column":"payload_json","inside":true}]},
"memory_events":{"digest":"f771000a8a81ab6f046a62b3105b367fd6db8d3d42eaa9973c5f3c93f6563426","steps":[{"act":"delete","column":"subject_id","only":{"column":"subject_type","in":["user"]}}]},
"memory_feedback":{"digest":"45eba0dc9818612286419a7504a3546166abe9e5cec028d6623ae47ffffc4def","steps":[{"act":"delete","column":"subject_id","only":{"column":"subject_type","in":["user"]}}]},
"memory_projections":{"digest":"f951ad9d46b879a00d129aa82c601e77152674e196b934063d1e78fe70c1fcac","steps":[{"act":"delete","column":"subject_id","only":{"column":"subject_type","in":["user"]}}]},
"message_edits":{"digest":"4bbfdf42ae269abfaf3b84ca18a360ced3ddbfd9f7d316299630ce15f6844b11","steps":[{"act":"delete","column":"editor_id"}]},
"message_reactions":{"digest":"7eb97225ce79ef2f8f7fd6f5fb21bc276b418e5ceffac597b2a7fb9cf883db7f","steps":[{"act":"delete","column":"user_id"}]},
"message_reports":{"digest":"606921466a5e60cef7c6ad402d345844b594298365f9c3264d361e542cd11721","steps":[{"act":"clear","column":"reporter_id"}]},
"message_threads":{"digest":"78fa30800518e6cc33ebec05664ed064f476bf62a9f61ff25b1e81d3fb6ee2dd","steps":[{"act":"delete","column":"id","through":{"table":"message_thread_members","key":"thread_id","by":"user_id"},"alone":[{"table":"message_thread_members","key":"thread_id","by":"user_id"},{"table":"messages","key":"thread_id","by":"sender_id"},{"table":"events","key":"chat_thread_id","by":"id"},{"table":"rent_buddy_bookings","key":"telegraph_thread_id","by":"id"},{"table":"rab_introductions","key":"thread_id","by":"id"}]},{"act":"clear","column":"created_by"},{"act":"clear","column":"circle_owner_id","empty":["title"]}]},
"moderation_actions":{"digest":"94b50d3c8412c2568f5f8fa538fd4e8c38899d6186b64eaa473fd498d95206b3","steps":[{"act":"clear","column":"target_user_id","empty":["metadata"],"only":{"column":"action_type","in":["warn","message_limit","invite_limit","hosting_limit","discovery_hidden","rent_a_buddy_frozen","booking_frozen","temporary_suspension","permanent_ban","account_restored","bio_restricted","messaging_restricted","visibility_restricted","posts_hidden","content_flagged","content_removed","event_hide","event_cancel","event_remove","event_removed","event_restore","event_warn_host","circle_removed","trip_hidden","report_resolved","report_dismissed","report_actioned","message_limit_not_applied","temporary_suspension_not_applied","permanent_ban_not_applied","account_restored_not_applied"]}},{"act":"replace","column":"metadata","inside":true}]},
"moderation_report_captures":{"digest":"4197529c90cc353f0f6a6d22cd57c1e42d227743e80556e93438aa9748672037","steps":[{"act":"delete","column":"report_id","through":{"table":"moderation_reports","key":"id","by":"subject_user_id"}}]},
"moderation_reports":{"digest":"64c8267b82c7add8487539b44d6f2f3c6e081d7cf0944f749a64257565d8e54a","steps":[{"act":"replace","column":"subject_id"}]},
"notification_dispatch_pending":{"digest":"6a344badf0cc2739bbc44b32d6191e6fe97b99aed1b0486bf23ee836f6382a69","steps":[{"act":"delete","column":"recipient_id"},{"act":"delete","column":"sender_id"}]},
"notifications":{"digest":"cf9ed5f0e3acbbb07a1a88a463f27f0ea97e7185db901fe7a05d811290eff27f","steps":[{"act":"delete","column":"source_id","through":{"table":"safe_return_sessions","key":"id","by":"user_id"},"only":{"column":"source_type","in":["safe_return_session"]}},{"act":"delete","column":"source_id","inside":true,"only":{"column":"source_type","in":["trip_departure"]}},{"act":"replace","column":"source_id","inside":true},{"act":"replace","column":"metadata","inside":true}]},
"passport_telemetry_events":{"digest":"a9200bf68556415b0de297056f4c83b31dbe44722e87c290ff9c9bc35a21e050","steps":[{"act":"delete","column":"payload","inside":true}]},
"place_ai_summaries":{"digest":"5517e3923868a9140fcf062ad282112702096cb2b322f4feeb89ed33945dc923","steps":[{"act":"delete","column":"post_ids_used","through":{"table":"posts","key":"id","by":"author_id"}}]},
"place_best_of":{"digest":"c0887302567f526ec16048f7968e8b9e97050e925861750ce4537c7a5178290b","steps":[{"act":"delete","column":"top_videos","inside":true,"through":{"table":"posts","key":"id","by":"author_id"}},{"act":"delete","column":"top_photos","inside":true,"through":{"table":"posts","key":"id","by":"author_id"}},{"act":"delete","column":"top_viewpoints","inside":true,"through":{"table":"posts","key":"id","by":"author_id"}},{"act":"delete","column":"food_nearby","inside":true,"through":{"table":"posts","key":"id","by":"author_id"}},{"act":"delete","column":"top_experiences","inside":true,"through":{"table":"posts","key":"id","by":"author_id"}}]},
"place_image_reports":{"digest":"0a26d62cd2f25db71530e3eebfb6ac761819773badb002c8b432c88d7f598f56","steps":[{"act":"replace","column":"image_url","inside":true}]},
"place_living_cache":{"digest":"527fecd564eef26333dccd227bb28b695d99ca22f761d6b1ecbe9b959f77aada","steps":[{"act":"delete","column":"place_id","through":{"table":"posts","key":"canonical_place_id","by":"author_id"}},{"act":"delete","column":"payload","inside":true,"through":{"table":"posts","key":"id","by":"author_id"}},{"act":"delete","column":"payload","inside":true}]},
"place_merge_log":{"digest":"b6f244badbac9375367e5e38a6b62f83f85033da02617b61aa6b6ed112ea8802","steps":[{"act":"clear","column":"admin_id"}]},
"place_mismatch_reports":{"digest":"72027fe2e0f9e05711ace8422b48e9394fc5b104c878b4f1fbe6e38126ef6f3f","steps":[{"act":"clear","column":"reporter_id"}]},
"place_top_contributors":{"digest":"e602befede7c4c51cb828056e7e092e25aad1fb2b3018f0a8edf20b667e5b6ee","steps":[{"act":"delete","column":"user_id"}]},
"plan_attendance_events":{"digest":"161a3e4da80123b47ee9a5107108c86b695d3d12b89126d021273e3ca801f994","steps":[{"act":"clear","column":"actor_id"}]},
"plan_checkins":{"digest":"f9ca6487ed7039808734457c74b24c4f1641e89498dad0cbe99ce4e58e0d4480","steps":[{"act":"clear","column":"override_by","empty":["override_note"]}]},
"plan_geofences":{"digest":"4761dcb4ba97b0173991afa400716aaafc04c4b1ac7f14aee329452c0821fee2","steps":[{"act":"clear","column":"created_by"}]},
"portava_featured":{"digest":"6d8f94d1fa04e9df4f356aa3f83c57effcb9c7b7ac357ab515db9e266082d9dc","steps":[{"act":"delete","column":"post_id","through":{"table":"posts","key":"id","by":"author_id"}}]},
"post_bucket_ledger":{"digest":"b2f5731bc5adea8b771774598f3dd6feeee156f857f341daf196e07755d515d0","steps":[{"act":"delete","column":"post_id","through":{"table":"posts","key":"id","by":"author_id"}}]},
"post_event_links":{"digest":"dcc16e0408c8fb0dd0a336afd3b60327d29f9ebb07c772884d4faa4ee8e07a98","steps":[{"act":"delete","column":"post_id","through":{"table":"posts","key":"id","by":"author_id"}}]},
"post_media_moderation_ledger":{"digest":"acc2f56d60bfd2a26168ab64fc1e6539f23781bcdfcc9afd14e0bc2cfcacb4d8","steps":[{"act":"delete","column":"subject_user_id"},{"act":"delete","column":"storage_path","inside":true}]},
"price_baselines":{"digest":"bbbc09a999ab6dbad0c8714af0c46f6029d110cf05cc70a536b5df8e56e97de6","steps":[{"act":"clear","column":"verified_by"}]},
"profile_views":{"digest":"4ddf93e4070dc3fdaf2612186369c19ae0892bd6438f981c2a77aba82e5e5219","steps":[{"act":"delete","column":"viewer_id"}]},
"push_retry_queue":{"digest":"909f3ed8a38889535282e2bdf8ebfe9d667339067d1e86a6e3eb21b45ded7892","steps":[{"act":"delete","column":"notification_id","through":{"table":"notifications","key":"id","by":"actor_id"}},{"act":"delete","column":"payload","inside":true,"through":{"table":"notifications","key":"id","by":"actor_id"}},{"act":"replace","column":"payload","inside":true}]},
"rab_action_receipts":{"digest":"0307f07fbbf30a95ad0e45a5ae66f3b415eb949610e759b503f44fc31536f721","steps":[{"act":"replace","column":"actor_id"}]},
"rab_appointment_notices":{"digest":"f171d78486c60007063bfb67766edb9d612c0d902c660fe870d4008bfc1a394b","steps":[{"act":"delete","column":"recipient"},{"act":"delete","column":"offer_id","through":{"table":"rent_buddy_bookings","key":"id","by":"traveler_id"}}]},
"rab_approach_grants":{"digest":"de13605ba7077757231cb7f7016a60d3c49bad3e66c555ca646e3d0574f5f61d","steps":[{"act":"delete","column":"sender"},{"act":"delete","column":"viewer"}]},
"rab_cash_reports":{"digest":"4316dcda4653959350447e33fbb4f5046d7e7dd57cb6e9bf6a48aa3b75d99db9","steps":[{"act":"replace","column":"actor"}]},
"rab_experience_editions":{"digest":"5822934098608448c1e89f44d7c10a703d71a64a6dbdcf1fa4976e3323b0f3ec","steps":[{"act":"delete","column":"buddy_id","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}},{"act":"clear","column":"reviewed_by"}]},
"rab_finance_followups":{"digest":"d73de13108a95fd2195de4565c83c33037bc26fe3870d9a865981ea33151c6e4","steps":[{"act":"clear","column":"owner_id"}]},
"rab_finance_operators":{"digest":"78a74547c76aec2b07b828bc4fb5a6fb304648c2a0d28070a4a5f9c8fc1a9275","steps":[{"act":"delete","column":"user_id"}]},
"rab_gap_briefs":{"digest":"2b53b8233b95e11b6a6d9848c939ddd755f9d22220a20caf129e8d67de174f77","steps":[{"act":"delete","column":"request_id","through":{"table":"rent_buddy_requests","key":"id","by":"traveler_id"}}]},
"rab_gap_feedback":{"digest":"66aa4fade91d0bc4bf8d7d060096232db8994fed93d0f4ae1605e0e4d7c85081","steps":[{"act":"delete","column":"booking_id","through":{"table":"rent_buddy_bookings","key":"id","by":"traveler_id"}}]},
"rab_gap_recovery_consents":{"digest":"617026cb0ab04abb9f2f75fa7e2adf603f95af76bd214bf318fc1531a8c61d87","steps":[{"act":"delete","column":"traveler"},{"act":"delete","column":"enrollment","through":{"table":"rab_pilot_enrollments","key":"id","by":"traveler"}}]},
"rab_intro_contact_reports":{"digest":"32b8de5ba3885e4777427d2c279462c5c6620c185a0d7fe0bb45f98135d943a1","steps":[{"act":"replace","column":"reporter"}]},
"rab_intro_trials":{"digest":"a1f9533498d590a04e7aab3e804eb880d66ebfed7302e4051bc88219c5b0defc","steps":[{"act":"delete","column":"participant","through":{"table":"rab_trial_participants","key":"id","by":"traveler"}},{"act":"delete","column":"booking_id","through":{"table":"rent_buddy_bookings","key":"id","by":"traveler_id"}}]},
"rab_introductions":{"digest":"835a674f90a741e752c4566a451718cf3ed66f5e194ac23179df26a1f0c9e959","steps":[{"act":"delete","column":"traveler","only":{"column":"state","in":["suggested","requested","declined","withdrawn"]},"alone":[{"table":"rab_intro_contact_reports","key":"intro","by":"intro"}]},{"act":"delete","column":"recipient","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"},"only":{"column":"state","in":["suggested","requested","declined","withdrawn"]},"alone":[{"table":"rab_intro_contact_reports","key":"intro","by":"intro"}]},{"act":"clear","column":"traveler","empty":["shared"]},{"act":"clear","column":"recipient","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}},{"act":"clear","column":"sponsor"}]},
"rab_inventory_batches":{"digest":"ca1db1534514aff215e9ee0a40219b3e96c984420f5f6306c30f45beb35c3c53","steps":[{"act":"delete","column":"candidates","inside":true,"through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"},"alone":[{"table":"rent_buddy_bookings","key":"rab_terms_digest","by":"id","of":"terms_digest"}]}]},
"rab_meetup_devices":{"digest":"947a2c8d05014528c991e933eb4601e77bf83789f913d94aff223097ff54400a","steps":[{"act":"delete","column":"actor"},{"act":"delete","column":"booking_id","through":{"table":"rent_buddy_bookings","key":"id","by":"traveler_id"}}]},
"rab_owner_absences":{"digest":"7dc4646841ef74f307eefb7cc18bbadaafe3326716b5ac737d93d191d714381e","steps":[{"act":"replace","column":"issuer","number":"coordinator"}]},
"rab_owner_operations":{"digest":"b6d9ef67a6dda6a45e93b1e370f752efbe7278073863476f619cc0dcd8c8e485","steps":[{"act":"replace","column":"payer","number":"trail_plan"},{"act":"replace","column":"issuer","number":"coordinator"}]},
"rab_payer_reservations":{"digest":"de96badae03d65f670e39ce8c4ce2661de98167fa092b0e1ddc0a7ae4d8b2ed2","steps":[{"act":"replace","column":"payer","number":"trail_plan"},{"act":"replace","column":"coordinator","number":"coordinator"},{"act":"replace","column":"issuer","number":"coordinator"}]},
"rab_pilot_delays":{"digest":"2ce31eb8cdb6470554676372891be1d5853dc5a6586733e164696f691ad397ea","steps":[{"act":"delete","column":"booking_id","through":{"table":"rent_buddy_bookings","key":"id","by":"traveler_id"}}]},
"rab_pilot_enrollments":{"digest":"09efb7f3b9eecdf1f626a2562cdfb23c5177cf04f841bd7d552e8b339094c72a","steps":[{"act":"delete","column":"traveler"},{"act":"delete","column":"participant","through":{"table":"rab_trial_participants","key":"id","by":"traveler"}},{"act":"delete","column":"request_id","through":{"table":"rent_buddy_requests","key":"id","by":"traveler_id"}}]},
"rab_plan_receipts":{"digest":"eb21c939805a9c6c50ba0912cf23e3ee35062d98f66783b247fed69c1189985f","steps":[{"act":"delete","column":"plan_id","through":{"table":"rab_service_plans","key":"id","by":"traveler"}},{"act":"clear","column":"receipt","inside":true,"through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}}]},
"rab_proposal_effort":{"digest":"15ec157b6de01895f83283bc1f8fb164b7a2fa61a0bbce91bac419bb4901f52a","steps":[{"act":"delete","column":"buddy_id","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}},{"act":"delete","column":"request_id","through":{"table":"rent_buddy_requests","key":"id","by":"traveler_id"}}]},
"rab_provider_evidence":{"digest":"9f2b85c8b6a028e8db455dd67b9593ef4d38a87d94236b0fef1872ba130e6ac1","steps":[{"act":"delete","column":"buddy_id","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}}]},
"rab_radar_deliveries":{"digest":"7683cf3b81c3b81fa8fada307b892e8950d23294b08733f5a8d1c211c7169071","steps":[{"act":"delete","column":"buddy_id","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}},{"act":"delete","column":"request_id","through":{"table":"rent_buddy_requests","key":"id","by":"traveler_id"}}]},
"rab_radar_preferences":{"digest":"984d96d86710cda86c7ebddde7bfc4278b9ff220e7d92e8e551a70794838b2d4","steps":[{"act":"delete","column":"buddy_id","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}}]},
"rab_referral_requests":{"digest":"ea96519ecb2085111fe98441ccff17c2dae1ef8ffd3d2b823c944f009d300984","steps":[{"act":"delete","column":"traveler"}]},
"rab_rescue_responses":{"digest":"ccf1788a3233a0e0ebe8101e16ac012a05be6bc135a551371a49dac69a069663","steps":[{"act":"delete","column":"responded_by"},{"act":"delete","column":"buddy","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}},{"act":"delete","column":"offer","through":{"table":"rent_buddy_bookings","key":"id","by":"traveler_id"}}]},
"rab_rescue_routes":{"digest":"e5283c3ad0be7f36cf87a206535e6b2c12d7c8daf3f6a8dc75a0704fa2e07f9b","steps":[{"act":"delete","column":"booking_id","through":{"table":"rent_buddy_bookings","key":"id","by":"traveler_id"}},{"act":"delete","column":"issuer"}]},
"rab_review_appeals":{"digest":"2885b1d902c66b215e3b7ccae905f28c33bd95d9ff34cb7432029d46c4e2ffa8","steps":[{"act":"delete","column":"review_id","through":{"table":"rent_buddy_reviews","key":"id","by":"reviewee_id"}},{"act":"replace","column":"appellant"},{"act":"clear","column":"decided_by"}]},
"rab_review_effects":{"digest":"74276f2806f0c698eef9dd84a85493be50786da0ad2a70c885109e2e595f352d","steps":[{"act":"delete","column":"review_id","through":{"table":"rent_buddy_reviews","key":"id","by":"reviewee_id"}}]},
"rab_service_plans":{"digest":"fdc83caa514fb86cd8dcfe4a97bafc7d0d9a85ab87decd28ff5b9a7aac1fc830","steps":[{"act":"replace","column":"traveler","empty":["decision","incoming_token","reviewed_token"]},{"act":"clear","column":"decision","inside":true,"through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}}]},
"rab_source_contracts":{"digest":"c8e55bc5282f5732b89ee13b7ff21f9044d75aa29e61b2e89ed5b95172f38fec","steps":[{"act":"delete","column":"subject"},{"act":"delete","column":"subject","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}},{"act":"delete","column":"principal"}]},
"rab_source_publications":{"digest":"4b459136f818d34f09e6ed166bddc1c5b665fab743e89e2b956d8cb0872e59b5","steps":[{"act":"delete","column":"subject"},{"act":"delete","column":"subject","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}},{"act":"replace","column":"principal"}]},
"rab_staffing_cases":{"digest":"9b5680ea723bf700c48d3d449801ee672618058ae7480c9190d33b8963185da3","steps":[{"act":"clear","column":"owner_id"}]},
"rab_trial_participants":{"digest":"7f53f95a49fde75486b6948073fbd119168e53100e0c49e1c04b7f124dcccc03","steps":[{"act":"delete","column":"traveler"}]},
"rab_trip_projections":{"digest":"8ecf5c588c6e1264e7dc0672f32e6a7884e3a1bed619f425787f4bf3798c6286","steps":[{"act":"delete","column":"request_id","through":{"table":"rent_buddy_bookings","key":"id","by":"traveler_id"}},{"act":"delete","column":"offer_id","through":{"table":"rent_buddy_bookings","key":"id","by":"traveler_id"}}]},
"rab_unsubmitted_releases":{"digest":"146783c133cd3de5021c1b0a67a2e5647a9329483ea3cf04182e16defe6f5b71","steps":[{"act":"replace","column":"coordinator","number":"coordinator"}]},
"rank_event_outcome_receipts":{"digest":"ced18aab5e049048cc54fab763b5e1ff0e68780da732ed909150777eecd7b2a3","steps":[{"act":"delete","column":"item_id"}]},
"rank_events":{"digest":"a7d11629e41e7d0a270f92bb7384cfb16de2d5d92faaaebe6d017f08099e7bae","steps":[{"act":"delete","column":"item_id"},{"act":"delete","column":"item_id","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}}]},
"ranking_debug_samples":{"digest":"3eba3cb2cf28cfdf85383dc7ffa24273dc24b7e5ac0167397492d76e47add6ce","steps":[{"act":"delete","column":"viewer_id"},{"act":"delete","column":"item_id"}]},
"recommendations":{"digest":"94788227aafae7d37ad3a18d5cae1d81da7892d92a1653273fa7b87c55605744","steps":[{"act":"replace","column":"item_ids"}]},
"rent_buddy_admin_access_logs":{"digest":"d0dca8c72ef9c62bb462ac2c13a0b22008a9ec6e2787c1f8943aba690be5a18a","steps":[{"act":"clear","column":"resource_id","empty":["reason"]},{"act":"clear","column":"resource_id","through":{"table":"rent_buddy_safety_events","key":"id","by":"actor_user_id"}}]},
"rent_buddy_admin_actions":{"digest":"76825166354763ab81eec8fac82e16f6b97b7021b658e2ecedc232e451c553dc","steps":[{"act":"replace","column":"target_id","empty":["notes"]},{"act":"replace","column":"target_id","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"},"empty":["notes"]},{"act":"replace","column":"target_id","through":{"table":"rent_buddy_applications","key":"id","by":"user_id"},"empty":["notes"]},{"act":"replace","column":"target_id","through":{"table":"rent_buddy_policy_flags","key":"id","by":"flagged_user_id"},"empty":["notes"]}]},
"rent_buddy_bookings":{"digest":"444a5a2ffd1ac5500d89c335f612f0694b515016c192b7bace7b391831e3d9a9","steps":[{"act":"clear","column":"traveler_id","empty":["cancellation_reason","notes","route_plan","rab_meeting_label","trip_id","rab_open_key","rab_open_digest","rab_market_offer_terms","rab_gap_receipt"],"only":{"column":"status","in":["cancelled_by_traveler"]}},{"act":"clear","column":"traveler_id","empty":["notes","route_plan","rab_meeting_label","trip_id","rab_open_key","rab_open_digest","rab_market_offer_terms","rab_gap_receipt"]}]},
"rent_buddy_launch_audit_logs":{"digest":"3ede02772e967b3e2f9296a0a454928b77b5c1af33787a8d11f3daa60abc7e61","steps":[{"act":"replace","column":"metadata","inside":true}]},
"rent_buddy_marketplace_analytics_events":{"digest":"d67f820d7498d86ef4ad14534bcff1c69a4623c99c918d349ba9742852474728","steps":[{"act":"delete","column":"user_id"}]},
"rent_buddy_policy_flags":{"digest":"aca79d62a2a8458ee31c4f42cf334a7457ce5d830fe473f8c5b23d8fffdf4761","steps":[{"act":"clear","column":"flagged_user_id","empty":["matched_text_excerpt","admin_notes"],"only":{"column":"status","in":["resolved","dismissed"]}}]},
"rent_buddy_profiles":{"digest":"62f98ee6e6e11c23f9a4caf52a7e287ea93e0c4ce9ea373a74ae6969c94b93bd","steps":[{"act":"clear","column":"user_id"}]},
"rent_buddy_requests":{"digest":"2097c97df6b452fe0e38997ee102d5a19f30f67c613fba86dfab094c874c06d6","steps":[{"act":"take out","column":"notified_buddy_ids","through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}}]},
"rent_buddy_review_notes":{"digest":"3f8fabb3a70c512938a49d9305506be6b734c454b2bc517e22f64c887cd274d1","steps":[{"act":"replace","column":"author_id"}]},
"rent_buddy_reviews":{"digest":"8beedfa860f23ae94706e07420b283de6fe95a8ffc3aecf9f093a7e099a088db","steps":[{"act":"clear","column":"reviewer_id","empty":["body","photos","private_admin_note","safety_score","communication_score","punctuality_score","category_ratings"]}]},
"rent_buddy_route_change_requests":{"digest":"d5265bac5b2cac943e5f6bd18535bd6c42cca10f549eae109711976598353e74","steps":[{"act":"delete","column":"booking_id","through":{"table":"rent_buddy_bookings","key":"id","by":"traveler_id"}},{"act":"clear","column":"requested_by","empty":["reason"]}]},
"rent_buddy_route_stops":{"digest":"546556b62b2ec94df43c048c76d4f77676aaa5c4ffa6577995b8d21b7a4fafe8","steps":[{"act":"delete","column":"booking_id","through":{"table":"rent_buddy_bookings","key":"id","by":"traveler_id"}}]},
"rent_buddy_safety_checkins":{"digest":"c1d425f4ba5479abb502063140f97fd300e79215ba5a54b0184698cb929c1ed7","steps":[{"act":"clear","column":"user_id","empty":["response"],"only":{"column":"checkin_type","in":["arrival","arrived","started","check_ok"]}}]},
"rent_buddy_safety_events":{"digest":"83f717cd0c3a0d62c6c7dadfaf31ce1d08e25d609482d8c49bcd36c2ccd9600e","steps":[{"act":"replace","column":"metadata","inside":true},{"act":"replace","column":"metadata","inside":true,"through":{"table":"rent_buddy_profiles","key":"id","by":"user_id"}}]},
"rent_buddy_search_events":{"digest":"e27c5ac528eb8359aff7ab58e26bbde4dfd337dcf60c901640f2d8199814ff5f","steps":[{"act":"delete","column":"user_id"}]},
"rent_buddy_tag_consents":{"digest":"44df4725ec8799c5cfb62bba5de968c25d0d3f0475fe3294468aecca213c5ee5","steps":[{"act":"delete","column":"requester_id"},{"act":"delete","column":"target_id"}]},
"rent_buddy_tips":{"digest":"34a39c777ec596a894b202238ac9b2e992d6a5a9d43b6595d2bbb8b42511f0ce","steps":[{"act":"clear","column":"traveler_id","empty":["note"]}]},
"report_evidence":{"digest":"54f51c3772cfe2e76d218b949583be3e60e649b3700ec736731863674ea6fd9a","steps":[{"act":"replace","column":"content_ref"},{"act":"replace","column":"metadata","inside":true}]},
"reports":{"digest":"0a9cde3fbfccd817e4cee2716a40bebcb48b9ce46f938d53c58701b4fb1238d4","steps":[{"act":"replace","column":"target_id"},{"act":"clear","column":"context_id"},{"act":"clear","column":"reporter_id"}]},
"reviews":{"digest":"7b2dfab518d29d64fcfaf1609015864374d2f45637732b2170ce30e867f6dc71","steps":[{"act":"take out","column":"reported_by"}]},
"roam_activity_deliveries":{"digest":"a03907a5c66f36dcdae0862a86538877cd5c83cff0eda4aba1be809e97396656","steps":[{"act":"clear","column":"sender","only":{"column":"topic","in":["meeting_point","join_decision"]}}]},
"roam_admission_receipts":{"digest":"c2a54cf29231c9433e9b875d64abb8333875081e20e7d141541f5e5f8e8f2976","steps":[{"act":"delete","column":"outcome","inside":true},{"act":"replace","column":"command","inside":true},{"act":"replace","column":"actor_id"}]},
"roam_assistance_grants":{"digest":"4aa23fd802cc9782424c553d0d37de6471fb8508e5f93020e8b2a2bd2f451770","steps":[{"act":"delete","column":"host_id"}]},
"roam_coord_operations":{"digest":"9491bd9dbe2b8a5abf9842c2c87be576015b3136073a2095a94a05ee7441a384","steps":[{"act":"replace","column":"principal","number":"coordinator"}]},
"roam_core_jobs":{"digest":"fb059c74a920e65e56520e6f682c728da1748b88cdc6835beab03f99de0b57a2","steps":[{"act":"replace","column":"principal","number":"coordinator"}]},
"roam_delegations":{"digest":"ba81388747c533695307a665735f4cf45657ce096356a315a718e6fb59a279a4","steps":[{"act":"delete","column":"principal"}]},
"roam_delivery_jobs":{"digest":"74fb9ff091a33b1bf16ca08f7ba5b240ff8a15b7e34004f5afda01c0fda6e0a5","steps":[{"act":"delete","column":"viewer"}]},
"roam_final_applications":{"digest":"6ba532b4d2213e395c9c2c341ff09c9bed81b7f4b45d3a088700209cfca535a7","steps":[{"act":"delete","column":"viewer"}]},
"roam_media_search_slates":{"digest":"85d3b9b70466361b802b0fa959fb486d98a1332d81b2d7fd5da8fdee6354e206","steps":[{"act":"delete","column":"publisher"}]},
"roam_occurrences":{"digest":"db0f25a8d49283d9f51796c76c5c1e921f9ead104160ffa68388e4cf88e627da","steps":[{"act":"take out","column":"cohosts"},{"act":"replace","column":"creation_terms","inside":true}]},
"roam_trip_links":{"digest":"45e37f7cc2964576afe66df1f46c632c991e3f2304173184cf5beaef4083a85c","steps":[{"act":"delete","column":"booker"},{"act":"take out","column":"consented"},{"act":"take out","column":"people"}]},
"safe_return_contacts":{"digest":"c148d539b520253f232278dff2f7270a15b9162386dc1b62419308332a648414","steps":[{"act":"clear","column":"contact_user_id","empty":["contact_name","contact_phone","contact_email"]}]},
"safe_return_events":{"digest":"51c9be01023db70540ba6b39925016f8ef175786f9765e9893de647921789f18","steps":[{"act":"replace","column":"metadata","inside":true}]},
"safe_return_start_receipts":{"digest":"ba4e834863381863668b1cb72b07095737c4ea04a4ae9c41ca69bcd2cc4205f1","steps":[{"act":"delete","column":"user_id"}]},
"shared_moment_audit_events":{"digest":"bfa45ba23e6f535a68bc8897ccb925a8332ae7fb5aa806d53a4bc30395315fb6","steps":[{"act":"delete","column":"actor_id"},{"act":"replace","column":"metadata","inside":true}]},
"shared_moment_contributions":{"digest":"4aaff9ed4c896296db6ecc326ecc5afa0af0fa13a9699a86248fa1c1ea80f471","steps":[{"act":"delete","column":"contributor_id"}]},
"shared_moments":{"digest":"213b89b023ec3de66c6b916d0de381a9d44c24f6d4f1e777ca71698442335c0d","steps":[{"act":"delete","column":"owner_id","alone":[{"table":"shared_moment_memberships","key":"moment_id","by":"user_id"},{"table":"shared_moment_contributions","key":"moment_id","by":"contributor_id"}]},{"act":"clear","column":"owner_id"}]},
"stamp_admin_audit_log":{"digest":"ebc75a784a1b1a292738aded04a66a9160adb03658cbe3749e76c3705a801d3e","steps":[{"act":"replace","column":"admin_id"}]},
"stamp_artwork_versions":{"digest":"a3f1d5b698da7c16c3147f31ddcd45543e3146eebdce01300d46842e9135333b","steps":[{"act":"clear","column":"created_by_admin_id","empty":["generation_metadata"],"only":{"column":"generation_source","in":["admin_upload"]}},{"act":"clear","column":"created_by_admin_id"},{"act":"clear","column":"reviewed_by_admin_id"}]},
"stamp_award_events":{"digest":"f511bd11a1987a31700b674a1a5c4135d2881849a94e32d6c4389a90b4064e98","steps":[{"act":"replace","column":"source_id","number":"stamp_source"},{"act":"replace","column":"idempotency_key","inside":true,"number":"stamp_source"}]},
"stamp_generation_queue":{"digest":"e9b92152233ccae75355e2a01e1a2e3b29bbdb704bd39a94071950d1f5996859","steps":[{"act":"replace","column":"triggered_by_action","inside":true}]},
"stamp_reconciliation_log":{"digest":"063f99b446f0a17e58e338704eb91883bb52c94736286acc24e82f9d1f33831e","steps":[{"act":"delete","column":"source_id","through":{"table":"user_stamps","key":"id","by":"user_id"},"only":{"column":"source_table","in":["user_stamps"]}}]},
"stories":{"digest":"7ab46e7e80f6b8d52b031f813350d15605d26f07d2cce6942eebc5611b61c642","steps":[{"act":"take out","column":"allowed_user_ids"},{"act":"take out","column":"hidden_user_ids"}]},
"story_purge_queue":{"digest":"547e2c1912c33c97dfe5e96521559b1b6e0c94a7890accd047efdc9ea4ec5ac2","steps":[{"act":"delete","column":"owner_id"}]},
"telegraph_forward_media_jobs":{"digest":"8c8e838db1499800fa4f4f0a85ff25f05be86ae880c34b8ad5df17ab11733f2c","steps":[{"act":"delete","column":"forwarder_id","only":{"column":"state","in":["ready"]}}]},
"telegraph_outbox":{"digest":"82789841b227cd17964fa200219a06f6b4aec40207d1b08d79ef98528ab3a27c","steps":[{"act":"delete","column":"actor_id"}]},
"telegraph_report_evidence":{"digest":"ed8ed788fa4f2620cc1e12fccc70cbb6439a6a5de621e586ed92286622231c73","steps":[{"act":"clear","column":"author_id"},{"act":"replace","column":"context","inside":true,"addresses":"stay"}]},
"thread_reports":{"digest":"381785567461e6544f85b8455cf9fa657627a7df558b5597831a07d4bd68554e","steps":[{"act":"clear","column":"reporter_id"}]},
"trail_edges":{"digest":"59ad067dd022ab65944eeaa870c1dfb4d68bf4919b32ac205d90fcb7c87214f3","steps":[{"act":"clear","column":"declared_by"}]},
"trail_fare_bookings":{"digest":"fc19cafd0b86b963693bcec0a1fd91f2057c492696d179e9a84a849925d6eff0","steps":[{"act":"replace","column":"invoice","inside":true,"number":"trail_plan"}]},
"trail_fare_instructions":{"digest":"6ffe97b16de22dfbc5cf6587d232bef585d0c1b743d62498e9adef9bfc3147f0","steps":[{"act":"replace","column":"payer","number":"trail_plan"},{"act":"replace","column":"material","inside":true,"number":"trail_plan"},{"act":"replace","column":"activity","inside":true,"number":"trail_plan"}]},
"trail_itinerary_contributions":{"digest":"b680eb5373b7f650666d61673f62cb812f5a2a5b598255e0f037ded3505c11e3","steps":[{"act":"delete","column":"person"}]},
"trail_itinerary_decisions":{"digest":"1ef8969db7e11ba13a45c2bfa22776798876f5029da7a69273f825f212fbb547","steps":[{"act":"delete","column":"person"}]},
"trail_itinerary_layouts":{"digest":"7641860e57e6658f5d921c459ffb3a805cee645c2f191daa95c3c5baed69a676","steps":[{"act":"clear","column":"author_id"}]},
"trail_itinerary_quotes":{"digest":"4e1dffe5bf417498d246a4d9932d95d93825af355a2d5c70dc847433a5817913","steps":[{"act":"replace","column":"legs","inside":true,"number":"trail_plan"}]},
"trail_itinerary_requests":{"digest":"5ee2717767688246eaa27935c62b4086de8bcd81489e1aaa7326530502f1faab","steps":[{"act":"delete","column":"viewer"},{"act":"replace","column":"attendees","number":"trail_plan","empty":["active"]},{"act":"replace","column":"payers","number":"trail_plan","empty":["active"]},{"act":"replace","column":"binding","inside":true,"number":"trail_plan"}]},
"trail_itinerary_versions":{"digest":"e07d6061fc97751e3913b16211fe581df5d69f7740fa497dd72be5c0f2d1368d","steps":[{"act":"replace","column":"allocations","inside":true,"number":"trail_plan"}]},
"trail_mixed_recoveries":{"digest":"703e0efac72ebb34d7a4789aea1423f12636016a13e3b3649a59e78c0f375d52","steps":[{"act":"replace","column":"organizer","number":"trail_plan"},{"act":"replace","column":"principal","number":"coordinator"}]},
"trail_party_funding":{"digest":"8126d6411b09f29473fc1a858b500cc2fb18bd343657b6254c6f1164b647cbf8","steps":[{"act":"delete","column":"payer"}]},
"trail_party_funding_releases":{"digest":"d0ad3f526c74bd895924e1a79855644cad461302fcab6dc3ecb80f8b98b885a0","steps":[{"act":"delete","column":"payer"}]},
"trail_personal_routine_decisions":{"digest":"007f0536a587cde74769cc6da29d83dc16d6fa3cfcb9ba3812d95daae61a3505","steps":[{"act":"delete","column":"person"}]},
"trail_retired_replacements":{"digest":"a10c3cfd846dabbe2840a0d6565cc72be0b728b32da42e24bae6ea97a8368db0","steps":[{"act":"delete","column":"organizer"},{"act":"replace","column":"registration","inside":true,"number":"coordinator"}]},
"trails":{"digest":"81c200f553e9ee299614ce4709dc3880aed93e5fa5c91942f2c673b763988ea6","steps":[{"act":"delete","column":"created_by","only":{"column":"review_state","in":["pending","rejected"]},"alone":[{"table":"trail_follows","key":"trail_id","by":"user_id"},{"table":"content_trails","key":"trail_id","by":"contributor_id"},{"table":"trail_content_suggestions","key":"trail_id","by":"suggested_by"},{"table":"trail_reports","key":"trail_id","by":"id"}]}]},
"trend_integrity_reviews":{"digest":"a8483a22b8a5c7cc78789ad0b4f5ce6be07be364c658f5e180a25a71235eec24","steps":[{"act":"clear","column":"reviewed_by"}]},
"trip_activity_log":{"digest":"47957c009c483960815dc8f69e5c2b7de03ac5d68c6065655c47fa1a7883716b","steps":[{"act":"replace","column":"metadata","inside":true}]},
"trip_checklists":{"digest":"ec61ed6fe12e47faac73a558c13a17ff323ca88fa03b9219c1793fb23160d28b","steps":[{"act":"clear","column":"created_by"}]},
"trip_command_receipts":{"digest":"323dee3fd7097695e797aa2a2c71b7c16c506c5d233ce99a3576e941c64c7617","steps":[{"act":"delete","column":"actor_user_id"},{"act":"replace","column":"result_json","inside":true}]},
"trip_crew_location_sessions":{"digest":"ecde840b81e7c8e2f4186f29e6eb3982da97c00e268b8e403648fca5fc39ec62","steps":[{"act":"take out","column":"allowed_member_ids"}]},
"trip_decisions":{"digest":"86595ceb3a69e7f432de84ba9d917b388b0670ae2bf51b3cdf19636177087076","steps":[{"act":"delete","column":"inputs_json","inside":true},{"act":"delete","column":"result_json","inside":true}]},
"trip_disruptions":{"digest":"6366095ca402c38cc49fda3180f9e888496b4158715088304eef34c155ef8317","steps":[{"act":"clear","column":"resolved_by"},{"act":"clear","column":"declared_by","empty":["note"]}]},
"trip_documents":{"digest":"9e05af7f3b5bfae06bf1ce9604078dd96ae2a705210a7bcd29c8d6389af09e8d","steps":[{"act":"delete","column":"creator_id","only":{"column":"is_private","in":["true"]}},{"act":"clear","column":"creator_id"}]},
"trip_events":{"digest":"3e1d520966e2e83d5c39aeab28f475c4cf36d81d2988ece0da7fd2cdf6c8df0a","steps":[{"act":"clear","column":"actor_user_id"},{"act":"replace","column":"payload_json","inside":true}]},
"trip_group_review_requests":{"digest":"1c869f5eff1ac88a1266d10a2792152bd1876b92e77ab93a63e54dbd45ebb903","steps":[{"act":"delete","column":"viewer"},{"act":"delete","column":"members"}]},
"trip_group_review_responses":{"digest":"e3a3badab1bbf6c8ee8386415d97b0c81dd9ea9524bec51605c5b6870c955b78","steps":[{"act":"delete","column":"person"}]},
"trip_invitation_response_scope":{"digest":"094a6d3bbf27dc2b08a7fa66e44c34823c41aac561540c9b353b51672acd5230","steps":[{"act":"delete","column":"host_id"},{"act":"delete","column":"traveler_id"}]},
"trip_meeting_checkpoints":{"digest":"092782f866099bbed99905918c4b2e46b1711da383c77c4b72b40db2d2d262c6","steps":[{"act":"delete","column":"created_by","alone":[{"table":"trip_meeting_checkpoint_participants","key":"checkpoint_id","by":"user_id"}]},{"act":"clear","column":"created_by"},{"act":"clear","column":"explanation","inside":true}]},
"trip_members":{"digest":"f67a0480203edb4faac797a8b174d5d5638e05439a8429100ebfa0909d979c3e","steps":[{"act":"delete","column":"trip_id","through":{"table":"trips","key":"id","by":"owner_id"},"only":{"column":"role","in":["invited"]},"alone":[{"table":"trip_return_invitations","key":"trip_id","by":"traveler_id","of":"trip_id"}]}]},
"trip_notes":{"digest":"c756895fe124d1fa6e7b02aba197077dd5322e66f4539edfd049d4752ef4e755","steps":[{"act":"delete","column":"author_id","only":{"column":"is_private","in":["true"]}},{"act":"clear","column":"author_id"}]},
"trip_organizer_offers":{"digest":"f606b5a2b7fd1a5ea5e2f80203674f6fd931706227746f8e74b7fe54c2847677","steps":[{"act":"delete","column":"organizer"},{"act":"delete","column":"successor"}]},
"trip_outcomes":{"digest":"bac269fe771e4220187635248de631f5220fb63d49241bcaadccb6b7731f6703","steps":[{"act":"delete","column":"plan_id","through":{"table":"trip_plan_items","key":"id","by":"creator_id"}},{"act":"replace","column":"evidence_json","inside":true}]},
"trip_place_copy_receipts":{"digest":"7e94de1d49516e64acc16e49f1972d6479466ec8b49f97456e1b252dc3618654","steps":[{"act":"delete","column":"actor"}]},
"trip_plan_item_audience":{"digest":"beb06b7831c2a7d165677b0c08600b25cd24861ad65a374fb878f3f968d341fd","steps":[{"act":"delete","column":"member_id"},{"act":"replace","column":"added_by"}]},
"trip_plan_items":{"digest":"33cb59fcc74f6e473a5958ee53011977db8515f655e164abaad4956f307a87ed","steps":[{"act":"delete","column":"creator_id","only":{"column":"privacy_scope","in":["private"]}},{"act":"delete","column":"creator_id","only":{"column":"plan_scope","in":["solo"]},"alone":[{"table":"trip_plan_participants","key":"plan_id","by":"user_id"},{"table":"trip_plan_item_audience","key":"plan_item_id","by":"member_id"}]},{"act":"delete","column":"creator_id","only":{"column":"privacy_scope","in":["selected_participants"]},"alone":[{"table":"trip_plan_item_audience","key":"plan_item_id","by":"member_id"}]},{"act":"clear","column":"creator_id","empty":["title","location_name","lat","lng","notes","description","city","country","place_id","source_id","route_stop_id"],"only":{"column":"location_is_private","in":["true"]}},{"act":"clear","column":"creator_id"},{"act":"clear","column":"added_by"}]},
"trip_proposals":{"digest":"92e09964b6055b1798dfed6922fca47105941aeedd170f207e2fe0e092639136","steps":[{"act":"replace","column":"payload_json","inside":true}]},
"trip_reservation_calendar_reviews":{"digest":"749e15a6d7db0916e304b3582d87b7faf15115575a3894c70907dae63d00e302","steps":[{"act":"delete","column":"owner_id"}]},
"trip_reservation_events":{"digest":"e862da4fb01ffdc0a97572e625f1d1e501952930c15ed99d34bc8a51c2eca37d","steps":[{"act":"clear","column":"actor_user_id"}]},
"trip_reservation_import_receipts":{"digest":"2d099f8918c3aba1c10e2c6b903ebdaa77ff2fe505087b5ea4b646ac5d83de67","steps":[{"act":"delete","column":"actor"}]},
"trip_return_invitations":{"digest":"4ab5571180e38d027d491e7120f35852a94c16efc2fe4af9add821d962ea2779","steps":[{"act":"replace","column":"host_id"}]},
"trip_snapshots":{"digest":"d1ec0ea9e0dc7b572db5d9fbff460a3b217b47e25b02346c11244ab251d94ba7","steps":[{"act":"delete","column":"trip_id","through":{"table":"trip_members","key":"trip_id","by":"user_id"}},{"act":"delete","column":"snapshot_json","inside":true}]},
"trip_subgroups":{"digest":"3a21347df1e488a80c17a754a607b522bfe76cf036e3927a26341126e968b9e5","steps":[{"act":"delete","column":"created_by","alone":[{"table":"trip_subgroup_members","key":"subgroup_id","by":"user_id"},{"table":"trip_plan_items","key":"subgroup_id","by":"id"}]},{"act":"clear","column":"created_by"}]},
"trip_transport_segments":{"digest":"244d3e0e86d388bc8a30aff93ea5166ee2295123d424a7404294d1b0516c4050","steps":[{"act":"delete","column":"created_by","only":{"column":"mode","in":["flight"]},"alone":[{"table":"layover_sessions","key":"arrival_segment_id","by":"user_id"},{"table":"layover_sessions","key":"departure_segment_id","by":"user_id"}]},{"act":"clear","column":"created_by","empty":["booking_ref"]}]},
"trips":{"digest":"53083295747f93da85fef0ed98801482701039b4bdbe3baf59ca5f701841d2d2","steps":[{"act":"delete","column":"owner_id","alone":[{"table":"trip_members","key":"trip_id","by":"user_id"},{"table":"message_threads","key":"trip_id","by":"id"},{"table":"posts","key":"trip_id","by":"id"},{"table":"reports","key":"target_id","by":"id"},{"table":"rab_gap_briefs","key":"trip_id","by":"request_id"},{"table":"rab_pilot_enrollments","key":"trip_id","by":"id"},{"table":"trip_plan_items","key":"trip_id","by":"creator_id"},{"table":"trip_notes","key":"trip_id","by":"author_id"},{"table":"trip_documents","key":"trip_id","by":"creator_id"},{"table":"trip_checklists","key":"trip_id","by":"created_by"},{"table":"trip_reservations","key":"trip_id","by":"user_id"},{"table":"trip_saved_places","key":"trip_id","by":"user_id"},{"table":"trip_goals","key":"trip_id","by":"owner_user_id"},{"table":"trip_proposals","key":"trip_id","by":"proposed_by"},{"table":"trip_subgroups","key":"trip_id","by":"created_by"},{"table":"trip_transport_segments","key":"trip_id","by":"created_by"},{"table":"trip_disruptions","key":"trip_id","by":"declared_by"},{"table":"trip_meeting_checkpoints","key":"trip_id","by":"created_by"},{"table":"plan_geofences","key":"trip_id","by":"created_by"},{"table":"plan_checkins","key":"trip_id","by":"user_id"},{"table":"trail_itinerary_requests","key":"trip","by":"attendees"},{"table":"shared_moments","key":"trip_id","by":"id"},{"table":"appeals","key":"target_id","by":"appellant_id"},{"table":"trail_itinerary_requests","key":"trip","by":"payers"}]},{"act":"clear","column":"cover_url","inside":true,"empty":["cover_media_type","cover_image_width","cover_image_height"]},{"act":"clear","column":"owner_id","empty":["home_timezone"]}]},
"trust_admin_actions":{"digest":"e464bf9bfb1aec94aff21168f0161feeae3fbf46c476634dacc65d8ec9f151fd","steps":[{"act":"clear","column":"target_user"}]},
"trust_events":{"digest":"ea86e9c33f98a116987e2b00688a32efec16183b45cc2f5ba2f884b1ae7432cc","steps":[{"act":"replace","column":"metadata","inside":true}]},
"trust_restrictions":{"digest":"7385f3101a25504507d4a99cf80a3b1a75bf88c9a8d3b9fa87067e042faee99a","steps":[{"act":"replace","column":"user_id","empty":["source_event_id","reason"]}]},
"trust_reviews":{"digest":"5b3f64c107b3c19750e7bb6a6e45cb8360242878b49cc5e1cc20e4bb1708ef6b","steps":[{"act":"replace","column":"metadata","inside":true}]},
"user_friendships":{"digest":"4af6a65bf2d324e02d4625388e9fa060ee1666878b9a2c6b58bcb4af4ec3c75a","steps":[{"act":"delete","column":"user_a"},{"act":"delete","column":"user_b"}]},
"user_stamps":{"digest":"7e499ca595747df782990de585f37170edfccbe07e15e4cedf4e1779a0a2a6e2","steps":[{"act":"replace","column":"source_id","number":"stamp_source"}]},
"user_suggestion_seen":{"digest":"b167139aac18979148b851752b8deb8076eb2048e27131db614ee96acd586093","steps":[{"act":"take out","column":"seen_ids"}]}
}$list$::pg_catalog.jsonb) r;
$fn$;
-- @@ rendered list: end

-- A step that empties a column needs one that may be empty. Asked of this database and not of the migrations, so that it
-- is right wherever the file is applied, and written down for the rollback. What cannot be opened is named at the end.
DO $open$
DECLARE c record;
BEGIN
  FOR c IN SELECT DISTINCT l.table_name,s.step->>'column' AS column_name FROM public.account_table_rulings() l CROSS JOIN LATERAL jsonb_array_elements(l.steps) s(step)
    JOIN pg_attribute a ON a.attrelid=to_regclass(format('public.%I',l.table_name)) AND a.attname=s.step->>'column' AND a.attnum>0 AND NOT a.attisdropped
    WHERE s.step->>'act'='clear' AND NOT coalesce((s.step->>'inside')::boolean,false) AND a.attnotnull AND a.attidentity=''
      AND NOT EXISTS(SELECT 1 FROM pg_constraint k WHERE k.conrelid=a.attrelid AND k.contype='p' AND a.attnum=ANY(k.conkey)) ORDER BY 1,2 LOOP
    INSERT INTO public.account_table_ruling_opened_columns(table_name,column_name) VALUES(c.table_name,c.column_name) ON CONFLICT DO NOTHING;
    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I DROP NOT NULL',c.table_name,c.column_name);
    RAISE NOTICE 'account_table_rulings: %.% may be empty from now on',c.table_name,c.column_name;
  END LOOP;
END $open$;

-- ── 2. A step as a statement ─────────────────────────────────────────────────
-- What the schema says about the columns of an ordinary table, or NULL when there is none of this name.
CREATE OR REPLACE FUNCTION public.account_table_ruling_columns(p_table text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
  SELECT pg_catalog.jsonb_object_agg(a.attname,pg_catalog.jsonb_build_object(
    'kind',CASE WHEN e.typname IN ('text','varchar') THEN 'text' ELSE e.typname END,
    'list',t.typcategory='A','needed',a.attnotnull,'computed',a.attgenerated<>'' OR a.attidentity<>'',
    'keyed',EXISTS(SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.conrelid=r.oid AND c.contype='f' AND a.attnum=ANY(c.conkey)),
    'labels',(SELECT pg_catalog.jsonb_agg(l.enumlabel) FROM pg_catalog.pg_enum l WHERE l.enumtypid=e.oid)))
  FROM pg_catalog.pg_class r JOIN pg_catalog.pg_attribute a ON a.attrelid=r.oid AND a.attnum>0 AND NOT a.attisdropped
    JOIN pg_catalog.pg_type t ON t.oid=a.atttypid JOIN pg_catalog.pg_type e ON e.oid=CASE WHEN t.typcategory='A' THEN t.typelem ELSE t.oid END
  WHERE r.relnamespace='public'::pg_catalog.regnamespace AND r.relname=p_table AND r.relkind='r';
$fn$;

-- One step of the list for this schema: which rows (`who`), what becomes of them (`change`, empty for a removal), and
-- whether the table asks for a declared erasure (`door`). NULL when it cannot be done here. The question before the
-- claim and the work itself both use this, so what was found possible is what is done. $1 is the person, $3 the number.
-- An id in a text is compared without regard to capital letters, because some routes store it the way an address had it.
-- An id has only plain letters, and with the rules of no language ("C") a long text is searched in a third of the time.
CREATE OR REPLACE FUNCTION public.account_table_ruling_sql(p_table text,p_step jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $fn$
DECLARE
  -- How an id is read from a column of either kind, and how the person is written beside it.
  read_as CONSTANT pg_catalog.jsonb := '{"uuid":"%s","text":"pg_catalog.lower(%s COLLATE pg_catalog.\"C\")"}';
  person CONSTANT pg_catalog.jsonb := '{"uuid":"$1","text":"$1::pg_catalog.text"}';
  act pg_catalog.text := p_step->>'act';
  col pg_catalog.text := p_step->>'column';
  cols pg_catalog.jsonb := public.account_table_ruling_columns(p_table);
  own pg_catalog.jsonb := cols->col;
  kind pg_catalog.text := own->>'kind';
  listed boolean := (own->>'list')::boolean;
  inside boolean := coalesce((p_step->>'inside')::boolean,false);
  prefix pg_catalog.text := coalesce(p_step->>'prefix','');
  starts pg_catalog.text := pg_catalog.replace(pg_catalog.quote_literal(pg_catalog.lower(prefix COLLATE pg_catalog."C")),'%','%%');
  written pg_catalog.text := pg_catalog.format('pg_catalog.lower(t.%I::pg_catalog.text COLLATE pg_catalog."C")',col);
  theirs pg_catalog.text; standing pg_catalog.text; sought pg_catalog.text; stand_in pg_catalog.text; who pg_catalog.text;
  change pg_catalog.text[] := '{}'; changed pg_catalog.text[] := '{}'; emptied pg_catalog.jsonb := coalesce(p_step->'empty','[]');
  part pg_catalog.jsonb; other pg_catalog.jsonb; key pg_catalog.jsonb; named pg_catalog.jsonb; its pg_catalog.jsonb; name pg_catalog.text;
  doors pg_catalog.jsonb := '{}'; opened boolean;
  -- With `addresses` the id stays where it is the folder of a stored file: after the name of a bucket or of a folder that has
  -- one for each person, and before a slash, also a slash as an address writes it. These are the folders that the clean-up of
  -- the files reads (services/accountDeletion/ownFolders.ts). Everywhere else the id goes.
  stays boolean := p_step ? 'addresses';
  slash CONSTANT pg_catalog.text := '(?:/|%2f|%252f)';
  folder CONSTANT pg_catalog.text := '(?:stories|memories|avatars|covers|message-upload-parts)'||slash;
  before_it CONSTANT pg_catalog.text := '(?:(?:post-media|profile-media|generated-media-private)'||slash||'(?:'||folder||')?|'||folder||')';
BEGIN
  IF stays AND (p_step->>'addresses'<>'stay' OR act IS DISTINCT FROM 'replace' OR NOT inside OR p_step ? 'through') THEN RETURN NULL; END IF;
  IF own IS NULL OR act IS NULL OR act NOT IN ('delete','clear','take out','replace') OR (act<>'delete' AND (own->>'computed')::boolean) THEN RETURN NULL; END IF;
  IF inside THEN
    IF listed OR kind NOT IN ('text','json','jsonb') OR prefix<>'' OR act='take out' THEN RETURN NULL; END IF;
  ELSIF kind NOT IN ('uuid','text') OR (prefix<>'' AND kind<>'text') THEN RETURN NULL; END IF;

  -- Which rows. `theirs` asks whether one id (%s) is the person, or the key of a row of theirs in another table. A text
  -- or a document is searched for it, and `sought` is then what was found there.
  part := p_step->'through';
  IF part IS NOT NULL THEN
    other := public.account_table_ruling_columns(part->>'table'); key := other->(part->>'key'); named := other->(part->>'by');
    IF key IS NULL OR named IS NULL OR (key->>'list')::boolean OR (named->>'list')::boolean
      OR key->>'kind' NOT IN ('uuid','text') OR named->>'kind' NOT IN ('uuid','text') OR (inside AND key->>'kind'<>'uuid') THEN RETURN NULL; END IF;
    name := pg_catalog.format(read_as->>(named->>'kind'),pg_catalog.format('o.%I',part->>'by'))||'='||(person->>(named->>'kind'));
    IF inside THEN
      -- Whoever has nothing there is done without reading a single text.
      standing := pg_catalog.format('FROM pg_catalog.regexp_matches(%s,''[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'',''g'') m(id) WHERE m.id[1]::pg_catalog.uuid IN (SELECT o.%I FROM public.%I o WHERE %s)',written,part->>'key',part->>'table',name);
      who := pg_catalog.format('EXISTS (SELECT 1 FROM public.%I o WHERE %s) AND EXISTS (SELECT 1 %s)',part->>'table',name,standing); sought := '(SELECT pg_catalog.string_agg(DISTINCT m.id[1],''|'') '||standing||')';
    ELSIF kind='uuid' AND key->>'kind'='uuid' THEN theirs := pg_catalog.format('EXISTS (SELECT 1 FROM public.%I o WHERE o.%I=%%s AND %s)',part->>'table',part->>'key',name);
    ELSE theirs := pg_catalog.format('EXISTS (SELECT 1 FROM public.%I o WHERE %s||pg_catalog.lower(o.%I::pg_catalog.text COLLATE pg_catalog."C")=pg_catalog.lower(%%s::pg_catalog.text COLLATE pg_catalog."C") AND %s)',part->>'table',starts,part->>'key',name); END IF;
  ELSIF inside THEN
    who := pg_catalog.format('pg_catalog.strpos(%s,$1::pg_catalog.text)>0',written); sought := '$1::pg_catalog.text';
    IF stays THEN
      sought := pg_catalog.format('(%L||$1::pg_catalog.text||%L||$1::pg_catalog.text||%L)','(?:(?<!'||before_it||')','|','(?!'||slash||'))');
      who := who||pg_catalog.format(' AND %s ~ %s',written,sought);
    END IF;
  ELSE theirs := (read_as->>kind)||'='||CASE WHEN prefix='' THEN person->>kind ELSE '('||starts||'||$1::pg_catalog.text)' END; END IF;
  who := coalesce(who,CASE WHEN listed THEN pg_catalog.format('EXISTS (SELECT 1 FROM pg_catalog.unnest(t.%I) x(id) WHERE %s)',col,pg_catalog.format(theirs,'x.id'))
    ELSE pg_catalog.format(theirs,pg_catalog.format('t.%I',col)) END);
  -- Only in these states. A state that the type does not have is a mistake in the list, and would match nothing for good.
  part := p_step->'only';
  IF part IS NOT NULL THEN
    its := cols->(part->>'column');
    IF its IS NULL OR (its->>'list')::boolean OR pg_catalog.jsonb_typeof(part->'in') IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(part->'in')=0
      OR (pg_catalog.jsonb_typeof(its->'labels')='array' AND NOT its->'labels' @> (part->'in')) THEN RETURN NULL; END IF;
    who := who||pg_catalog.format(' AND t.%I::pg_catalog.text=ANY(%L::pg_catalog.text[])',part->>'column',
      ARRAY(SELECT v.value FROM pg_catalog.jsonb_array_elements_text(part->'in') v(value)));
  END IF;
  -- Only what concerns nobody else. A name that is missing is nobody, any other than this one is somebody.
  FOR part IN SELECT v.value FROM pg_catalog.jsonb_array_elements(coalesce(p_step->'alone','[]')) v(value) LOOP
    other := public.account_table_ruling_columns(part->>'table'); key := other->(part->>'key'); named := other->(part->>'by');
    name := coalesce(part->>'of','id'); its := cols->name;
    IF its IS NULL OR key IS NULL OR named IS NULL OR (its->>'list')::boolean OR (key->>'list')::boolean OR its->>'kind' NOT IN ('uuid','text')
      OR key->>'kind' NOT IN ('uuid','text') OR named->>'kind' NOT IN ('uuid','text') THEN RETURN NULL; END IF;
    who := who||pg_catalog.format(' AND NOT EXISTS (SELECT 1 FROM public.%I a WHERE ',part->>'table')
      ||CASE WHEN its->>'kind'='uuid' AND key->>'kind'='uuid' THEN pg_catalog.format('a.%I=t.%I',part->>'key',name)
        ELSE pg_catalog.format('pg_catalog.lower(a.%I::pg_catalog.text)=pg_catalog.lower(t.%I::pg_catalog.text)',part->>'key',name) END
      ||CASE WHEN (named->>'list')::boolean THEN pg_catalog.format(' AND EXISTS (SELECT 1 FROM pg_catalog.unnest(a.%I) x(id) WHERE %s<>%s))',part->>'by',pg_catalog.format(read_as->>(named->>'kind'),'x.id'),person->>(named->>'kind'))
        ELSE pg_catalog.format(' AND %s<>%s)',pg_catalog.format(read_as->>(named->>'kind'),pg_catalog.format('a.%I',part->>'by')),person->>(named->>'kind')) END;
  END LOOP;

  -- What becomes of them.
  IF act='clear' AND inside THEN emptied := pg_catalog.jsonb_build_array(col)||emptied;
  ELSIF act='clear' THEN
    -- In a list there are other people as well, so it is not cleared.
    IF listed OR (own->>'needed')::boolean THEN RETURN NULL; END IF;
    change := ARRAY[pg_catalog.format('%I=NULL',col)];
  ELSIF act='take out' THEN
    IF NOT listed THEN RETURN NULL; END IF;
    change := ARRAY[pg_catalog.format('%1$I=ARRAY(SELECT x.id FROM pg_catalog.unnest(t.%1$I) WITH ORDINALITY x(id,at) WHERE (%2$s) IS NOT TRUE ORDER BY x.at)',col,pg_catalog.format(theirs,'x.id'))];
  ELSIF act='replace' THEN
    -- A key would look for a row with this number, and there is none.
    IF (own->>'keyed')::boolean THEN RETURN NULL; END IF;
    stand_in := CASE kind WHEN 'uuid' THEN '$3' ELSE pg_catalog.format('pg_catalog.left(%%s,%s)||$3::pg_catalog.text',pg_catalog.length(prefix)) END;
    change := ARRAY[CASE
      -- The number has the length and the signs of an id, so a document stays a document of the same shape.
      WHEN inside THEN pg_catalog.format('%1$I=pg_catalog.regexp_replace(t.%1$I::pg_catalog.text,%2$s,$3::pg_catalog.text,''gi'')::pg_catalog.%3$s',col,sought,kind)
      WHEN listed THEN pg_catalog.format('%1$I=ARRAY(SELECT CASE WHEN %2$s THEN %3$s ELSE x.id END FROM pg_catalog.unnest(t.%1$I) WITH ORDINALITY x(id,at) ORDER BY x.at)',col,pg_catalog.format(theirs,'x.id'),pg_catalog.format(stand_in,'x.id'))
      ELSE pg_catalog.format('%I=%s',col,pg_catalog.format(stand_in,pg_catalog.format('t.%I',col))) END];
  END IF;
  IF change<>'{}' THEN changed := ARRAY[col]; END IF;
  FOR name IN SELECT v.value FROM pg_catalog.jsonb_array_elements_text(emptied) v(value) LOOP
    its := cols->name;
    IF act='delete' OR its IS NULL OR name=ANY(changed) OR (its->>'computed')::boolean THEN RETURN NULL; END IF;
    changed := changed||name;
    IF NOT (its->>'needed')::boolean THEN change := change||pg_catalog.format('%I=NULL',name);
    ELSIF (its->>'keyed')::boolean THEN RETURN NULL;
    ELSIF (its->>'list')::boolean THEN change := change||pg_catalog.format('%I=''{}''',name);
    ELSIF its->>'kind' IN ('text','bytea') THEN change := change||pg_catalog.format('%I=''''',name);
    ELSIF its->>'kind'='bool' THEN change := change||pg_catalog.format('%I=false',name);
    ELSIF its->>'kind' IN ('json','jsonb') THEN change := change||pg_catalog.format('%1$I=(CASE pg_catalog.%2$s_typeof(t.%1$I) WHEN ''array'' THEN ''[]'' ELSE ''{}'' END)::pg_catalog.%2$s',name,its->>'kind');
    ELSE RETURN NULL; END IF;
  END LOOP;

  -- Better to know before the claim than after everything else is gone. Two row rules want the person in every row that can
  -- name them, until account_table_doors.sql brings the column that says that the person left.
  IF act='clear' AND p_table||'.'||col IN ('moderation_actions.target_user_id','message_threads.circle_owner_id') AND NOT cols ? 'person_left' THEN RETURN NULL; END IF;
  -- A trigger that never returns refuses every time. The ones named here do too, or return only for a change of their own.
  -- The same file opens some of them, and says for which change: the act, and the columns that it writes or looks at.
  IF pg_catalog.to_regprocedure('public.account_table_ruling_doors()') IS NOT NULL THEN EXECUTE 'SELECT public.account_table_ruling_doors()' INTO doors; END IF;
  opened := coalesce(doors->p_table ? (act||' '||(SELECT pg_catalog.string_agg(c.name,',' ORDER BY c.name COLLATE pg_catalog."C") FROM pg_catalog.unnest(CASE act WHEN 'delete' THEN ARRAY[col] ELSE changed END) c(name))),false);
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_trigger g JOIN pg_catalog.pg_proc f ON f.oid=g.tgfoid
    WHERE g.tgrelid=pg_catalog.to_regclass(pg_catalog.format('public.%I',p_table)) AND NOT g.tgisinternal AND g.tgenabled IN ('O','A') AND g.tgqual IS NULL
      AND (g.tgtype & CASE act WHEN 'delete' THEN 8 ELSE 16 END)<>0
      AND (act='delete' OR pg_catalog.cardinality(g.tgattr::pg_catalog.int2[])=0 OR EXISTS(SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid=g.tgrelid AND a.attnum=ANY(g.tgattr::pg_catalog.int2[]) AND a.attname=ANY(changed)))
      AND (f.prosrc !~* '\mreturn\M' OR f.proname=ANY(CASE act
        WHEN 'delete' THEN '{canonical_events_append_only,discovery_admin_audit_append_only,payment_ledger_append_only,guard_discovery_admin_audit_retention,trip_reservation_events_no_direct_delete}'
        ELSE '{canonical_events_append_only,discovery_admin_audit_append_only,trip_reservation_events_append_only,trip_events_refuse_update,payment_ledger_append_only,guard_trail_audit_redaction,intel_append_only}' END::pg_catalog.name[]))
      AND NOT (opened AND pg_catalog.strpos(f.prosrc,'public.account_table_ruling_now')>0)) THEN RETURN NULL; END IF;
  RETURN pg_catalog.jsonb_build_object('who',who,'change',pg_catalog.array_to_string(change,','),'door',act='delete' AND EXISTS(
    SELECT 1 FROM pg_catalog.pg_trigger g JOIN pg_catalog.pg_proc f ON f.oid=g.tgfoid WHERE g.tgrelid=pg_catalog.to_regclass(pg_catalog.format('public.%I',p_table))
      AND NOT g.tgisinternal AND (g.tgtype & 8)<>0 AND pg_catalog.strpos(f.prosrc,'portava.erasure_in_progress')>0));
END;$fn$;

-- ── 3. The question before the claim ─────────────────────────────────────────
-- p_rulings is {table: digest}, one for each table with a yes.
CREATE OR REPLACE FUNCTION public.account_table_rulings_ready(p_rulings jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  -- OFFSET 0 keeps the two parts apart: first which tables were asked about, and only for those what the schema says.
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_rulings)='object' THEN NOT EXISTS(
    SELECT 1 FROM (SELECT asked.table_name,asked.digest,r.digest AS listed,r.steps FROM pg_catalog.jsonb_each_text(p_rulings) asked(table_name,digest)
      LEFT JOIN public.account_table_rulings() r ON r.table_name=asked.table_name OFFSET 0) a
    WHERE a.listed IS NULL OR a.listed IS DISTINCT FROM a.digest
      OR EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(a.steps) s(step) WHERE public.account_table_ruling_sql(a.table_name,s.step) IS NULL))
    ELSE false END;
$fn$;

-- ── 4. The work ──────────────────────────────────────────────────────────────
-- Answers {touched, done}. `done` is read from the table afterwards and not from what was counted, so it is only true
-- when no row is left that a step is for. Every call finds its own rows again: whoever stops in between goes on later.
-- Two tables have row rules that hold for their owner too. With row_security off, a row that this function may not see is
-- an error. Otherwise it would look like a table with nothing left to do.
CREATE OR REPLACE FUNCTION public.apply_account_table_ruling(p_request uuid,p_token uuid,p_user uuid,p_table text,p_digest text,p_limit integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' SET lock_timeout='10s' SET row_security=off AS $fn$
DECLARE
  ruling record; step pg_catalog.jsonb; plan pg_catalog.jsonb; plans pg_catalog.jsonb := '[]'; picked pg_catalog.tid[]; stand_in pg_catalog.uuid;
  room integer := least(greatest(coalesce(p_limit,1),1),10000); touched integer := 0; n integer; any_there boolean := false; more boolean := false;
  declared pg_catalog.text := coalesce(pg_catalog.current_setting('portava.erasure_in_progress',true),'');
  doing pg_catalog.text; rule pg_catalog.text; col pg_catalog.text; place pg_catalog.text;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'account_table_ruling_needs_read_committed'; END IF;
  -- The same claim that prepare_account_auth_deletion asks for, before the identity deletion was sent.
  PERFORM 1 FROM public.user_deletion_requests d WHERE d.deletion_request_id=p_request AND d.execution_token=p_token AND d.user_id=p_user
    AND d.status='executing' AND d.execution_started_at IS NOT NULL AND d.execution_subject_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'account_table_ruling_unclaimed' USING HINT='Only the deletion of this person that is claimed now, with its own token, may change these rows.'; END IF;
  SELECT r.digest,r.steps INTO ruling FROM public.account_table_rulings() r WHERE r.table_name=p_table;
  IF NOT FOUND THEN RAISE EXCEPTION 'account_table_ruling_unknown: %',p_table; END IF;
  IF ruling.digest IS DISTINCT FROM p_digest THEN RAISE EXCEPTION 'account_table_ruling_changed: %',p_table
    USING HINT='The database has other steps for this table than the ones that were approved.'; END IF;
  FOR step IN SELECT v.value FROM pg_catalog.jsonb_array_elements(ruling.steps) WITH ORDINALITY v(value,at) ORDER BY v.at LOOP
    plan := public.account_table_ruling_sql(p_table,step);
    IF plan IS NULL THEN RAISE EXCEPTION 'account_table_ruling_unfit: %',p_table USING HINT='The table, a column or a trigger of it is not what this step was written for.'; END IF;
    plans := plans||pg_catalog.jsonb_build_array(plan||pg_catalog.jsonb_build_object('act',step->>'act','column',step->>'column','number',step->>'number'));
  END LOOP;

  BEGIN
    FOR plan IN SELECT v.value FROM pg_catalog.jsonb_array_elements(plans) WITH ORDINALITY v(value,at) ORDER BY v.at LOOP
      EXIT WHEN room=0;
      doing := pg_catalog.format('"%s" of %s.%s',plan->>'act',p_table,plan->>'column');
      -- Lock first and look second. A trip that nobody else is on has to be asked again once nobody can join it.
      EXECUTE pg_catalog.format('SELECT pg_catalog.array_agg(p.at) FROM (SELECT t.ctid AS at FROM public.%I t WHERE %s LIMIT $2 FOR UPDATE OF t) p',p_table,plan->>'who')
        INTO picked USING p_user,room;
      CONTINUE WHEN picked IS NULL;
      any_there := true;
      IF plan->>'act'='replace' THEN
        INSERT INTO public.account_table_ruling_numbers AS k(user_id,used_for) VALUES(p_user,coalesce('number '||(plan->>'number'),'table '||p_table))
          ON CONFLICT(user_id,used_for) DO UPDATE SET number=k.number RETURNING k.number INTO stand_in;
      END IF;
      INSERT INTO public.account_table_ruling_now(user_id,table_name,number) VALUES(p_user,p_table,stand_in);
      IF (plan->>'door')::boolean THEN PERFORM pg_catalog.set_config('portava.erasure_in_progress','on',true); END IF;
      EXECUTE CASE plan->>'act' WHEN 'delete' THEN pg_catalog.format('DELETE FROM public.%I t WHERE t.ctid=ANY($2) AND %s',p_table,plan->>'who')
        ELSE pg_catalog.format('UPDATE public.%I t SET %s WHERE t.ctid=ANY($2) AND %s',p_table,plan->>'change',plan->>'who') END USING p_user,picked,stand_in;
      GET DIAGNOSTICS n=ROW_COUNT;
      IF (plan->>'door')::boolean THEN PERFORM pg_catalog.set_config('portava.erasure_in_progress',declared,true); END IF;
      DELETE FROM public.account_table_ruling_now WHERE user_id=p_user;
      touched := touched+n; room := room-n;
    END LOOP;
    -- What the database checks at the end of a transaction is checked here, so that a refusal can say which table it was.
    SET CONSTRAINTS ALL IMMEDIATE;
  EXCEPTION WHEN OTHERS THEN
    -- Somebody else held a row, or the server was stopping. The next call can succeed.
    IF pg_catalog.left(SQLSTATE,2) IN ('08','40','53','57','58') OR SQLSTATE='55P03' THEN RAISE; END IF;
    -- The words of the refusal can hold a part of a row. Its code and the rule that refused do not.
    GET STACKED DIAGNOSTICS rule=CONSTRAINT_NAME,col=COLUMN_NAME,place=PG_EXCEPTION_CONTEXT;
    place := pg_catalog.substring(place,'function ([a-z0-9_.]+)\(');
    IF place LIKE '%apply_account_table_ruling' THEN place := NULL; END IF;
    RAISE EXCEPTION 'account_table_ruling_refused: %, code %, by %',doing,SQLSTATE,coalesce(place,NULLIF(rule,''),NULLIF(col,''),'the database')
      USING HINT='A rule of this table refuses the change, or one of a table that depends on it. Nothing was changed by this call.';
  END;

  -- Where no step found a row, that was already the answer.
  IF any_there THEN
    FOR plan IN SELECT v.value FROM pg_catalog.jsonb_array_elements(plans) v(value) LOOP
      EXECUTE pg_catalog.format('SELECT EXISTS(SELECT 1 FROM public.%I t WHERE %s)',p_table,plan->>'who') INTO more USING p_user;
      EXIT WHEN more;
    END LOOP;
  END IF;
  IF more AND touched=0 THEN RAISE EXCEPTION 'account_table_ruling_stuck: %',p_table
    USING HINT='A trigger of this table keeps the rows and gives no error.'; END IF;
  RETURN pg_catalog.jsonb_build_object('touched',touched,'done',NOT more);
END;$fn$;

-- ── 5. The last question before the identity goes ────────────────────────────
-- As the identity deletion is recorded, 4403 and 4411 ask once more whether this person has a Trail payment that is open or
-- that an operator has to settle. They look for the payer. A step can have put a number there by then, and days can lie
-- between the two, in which a bank can dispute the payment. So the same is asked here for every number that stands in for
-- this person, and refused with the same words, which the server knows. 4411 can still be missing. Then the first question
-- is asked alone.
CREATE OR REPLACE FUNCTION public.refuse_deletion_while_number_held() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE stand_in pg_catalog.uuid; needed boolean;
BEGIN
  -- Locked first, for the reason that 4411 gives: whoever changes a payment does the same.
  PERFORM 1 FROM public.trail_fare_instructions g WHERE g.payer IN (SELECT k.number FROM public.account_table_ruling_numbers k WHERE k.user_id=NEW.user_id) ORDER BY g.id FOR SHARE;
  FOR stand_in IN SELECT k.number FROM public.account_table_ruling_numbers k WHERE k.user_id=NEW.user_id LOOP
    IF public.account_trail_payment_open(stand_in) IS DISTINCT FROM false THEN RAISE EXCEPTION 'trail_payment_open'; END IF;
    CONTINUE WHEN pg_catalog.to_regprocedure('public.account_trail_payment_needs_operator(uuid)') IS NULL;
    needed := public.account_trail_payment_needs_operator(stand_in);
    IF needed IS NULL THEN RAISE EXCEPTION 'trail_payment_operator_unknown' USING HINT='A trigger of 4411 is missing or off.'; END IF;
    IF needed THEN RAISE EXCEPTION 'trail_payment_needs_operator'; END IF;
  END LOOP;
  RETURN NEW;
END;$fn$;
CREATE OR REPLACE TRIGGER refuse_identity_deletion_while_number_held BEFORE UPDATE OF execution_subject_id ON public.user_deletion_requests
  FOR EACH ROW WHEN (NEW.execution_subject_id IS NOT NULL AND OLD.execution_subject_id IS NULL AND NEW.user_id IS NOT NULL)
  EXECUTE FUNCTION public.refuse_deletion_while_number_held();

REVOKE ALL ON FUNCTION public.account_table_rulings(),public.account_table_ruling_columns(text),public.account_table_ruling_sql(text,jsonb),public.refuse_deletion_while_number_held(),
  public.account_table_rulings_ready(jsonb),public.apply_account_table_ruling(uuid,uuid,uuid,text,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.account_table_rulings_ready(jsonb),public.apply_account_table_ruling(uuid,uuid,uuid,text,text,integer) TO service_role;

DO $check$
DECLARE unfit text; waiting text; f text; r text;
BEGIN
  SELECT string_agg(l.table_name,', ' ORDER BY l.table_name) FILTER (WHERE NOT l.table_name=ANY(d.need_doors)),string_agg(l.table_name,', ' ORDER BY l.table_name) FILTER (WHERE l.table_name=ANY(d.need_doors))
    INTO unfit,waiting FROM public.account_table_rulings() l,(VALUES('{canonical_events,trend_integrity_reviews,trip_reservation_events,trip_events,moderation_actions,message_threads}'::text[])) d(need_doors)
    WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(l.steps) s(step) WHERE public.account_table_ruling_sql(l.table_name,s.step) IS NULL);
  IF unfit IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (account_table_rulings): this database cannot do what the list says for %',unfit; END IF;
  IF waiting IS NOT NULL THEN RAISE NOTICE 'account_table_rulings: % cannot be changed before account_table_doors.sql is applied',waiting; END IF;
  IF public.account_table_rulings_ready('{}') IS DISTINCT FROM true OR public.account_table_rulings_ready('{"a table that is not in the list":""}') IS DISTINCT FROM false
    THEN RAISE EXCEPTION 'POSTCONDITION FAILED (account_table_rulings): the question before the claim gives the wrong answer'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    FOREACH f IN ARRAY ARRAY['account_table_rulings()','account_table_ruling_columns(text)','account_table_ruling_sql(text,jsonb)','refuse_deletion_while_number_held()',
      'account_table_rulings_ready(jsonb)','apply_account_table_ruling(uuid,uuid,uuid,text,text,integer)'] LOOP
      IF has_function_privilege(r,'public.'||f,'EXECUTE') IS DISTINCT FROM (r='service_role' AND f ~ '^(account_table_rulings_ready|apply_)')
        THEN RAISE EXCEPTION 'POSTCONDITION FAILED (account_table_rulings): % and % do not fit',r,f; END IF;
    END LOOP;
    FOREACH f IN ARRAY ARRAY['public.account_table_ruling_numbers','public.account_table_ruling_now','public.account_table_ruling_opened_columns'] LOOP
      IF has_any_column_privilege(r,f,'SELECT') OR has_table_privilege(r,f,'INSERT') THEN RAISE EXCEPTION 'POSTCONDITION FAILED (account_table_rulings): % can reach %',r,f; END IF;
    END LOOP;
  END LOOP;
END $check$;
COMMIT;
