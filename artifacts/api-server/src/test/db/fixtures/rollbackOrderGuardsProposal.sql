-- PROPOSAL for review (D4-1, D8-5, D10-1, D15-1, D19-1, D20-1, D22-2, D2-5, D2-6). Not applied to any script: Codex decides.
-- Loaded only by rollbackOrderGuards.db.test.ts, which puts each part into a copy of its script.
--
-- These rollback scripts run while a later file still uses what they remove. Each part below belongs into the script
-- named above it, directly after its line "BEGIN;". The last one belongs directly before "COMMIT;" of the resume script.
-- A part only reads, apart from one lock for 4362, and refuses before the script has changed anything.
--
-- It looks for the later file's object and not for its receipt, because several scripts keep the receipt after they ran.
-- The parts come before any change of the rule for receipts: a removed receipt lets the planner put an older function
-- under a later file. Changing a script changes its checksum: renew the recorded ones in the same commit.

-- @@ 2026-12-16-4325-trip-invitation-responses-rollback.sql
-- D21-1, D20-1: 4327 checks invitations through this kernel branch.
DO $order$ BEGIN
 IF to_regprocedure('public.trip_invitation_response_once(jsonb,boolean)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4327 before 4325'; END IF;
END $order$;

-- @@ 2026-12-16-4326-trip-legacy-invitation-response-rollback.sql
-- D20-1: 4327 calls the function and 4328 changes it.
DO $order$ BEGIN
 IF to_regprocedure('public.trip_open_return_invite(uuid,uuid,uuid,text,jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4328 before 4326'; END IF;
 IF to_regprocedure('public.trip_invitation_response_once(jsonb,boolean)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4327 before 4326'; END IF;
END $order$;

-- @@ 2026-12-16-4327-trip-invitation-replay-rollback.sql
-- D19-1: the 4328 rollback needs this function.
DO $order$ BEGIN
 IF to_regprocedure('public.trip_open_return_invite(uuid,uuid,uuid,text,jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4328 before 4327'; END IF;
END $order$;

-- @@ 2026-12-16-4331-roam-request-receipt-rollback.sql
-- D15-1: host admission calls roam_request_recorded.
DO $order$ BEGIN
 IF to_regprocedure('public.trail_host_admission_current(public.roam_parties)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4348 before 4331'; END IF;
END $order$;

-- @@ 2026-12-16-4333-trail-dispatch-claim-rollback.sql
-- 4348 calls trail_dispatch_digest, and 4369 retires what it describes. D14-2 adds its own check.
DO $order$ BEGIN
 IF to_regprocedure('public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4369 before 4333'; END IF;
 IF to_regprocedure('public.trail_host_admission_current(public.roam_parties)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4348 before 4333'; END IF;
END $order$;

-- @@ 2026-12-16-4340-trip-reviewed-options-rollback.sql
-- D4-1: the comparison calls this projection.
DO $order$ BEGIN
 IF to_regprocedure('public.reviewed_trail_option_bookings(uuid,uuid,uuid,uuid,bigint)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4342 before 4340'; END IF;
END $order$;

-- @@ 2026-12-17-4363-roam-dispatch-withdrawal-rollback.sql
-- D8-5: order 4391, 4369, 4363.
DO $order$ BEGIN
 IF to_regprocedure('public.roam_apply_block_endings(public.roam_trip_links)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4391 before 4363'; END IF;
 IF to_regprocedure('public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4369 before 4363'; END IF;
END $order$;

-- @@ 2026-12-17-4370-account-deletion-progress-rollback.sql
-- 4376 and 4378 add to these counters.
DO $order$ BEGIN
 IF to_regprocedure('public.erase_account_post(uuid,uuid,uuid,uuid,uuid,uuid,text,text)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4378 before 4370'; END IF;
 IF to_regprocedure('public.remove_account_media_asset(uuid,jsonb,uuid,uuid,uuid,uuid,text,text)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4376 before 4370'; END IF;
END $order$;

-- @@ 2026-12-17-4372-rab-answer-write-deadline-rollback.sql
-- D22-2: only the body of 4372 itself may be dropped.
DO $order$ BEGIN
 IF EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('public.rab_answer_open_request(uuid,uuid,uuid,uuid,text,text)')
     AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')<>'41c8882da6e9b96b3dcb7c3eaad06e48cd249ddb60ba52eb0aba40445095c34a') THEN RAISE EXCEPTION 'Roll back 4374 before 4372'; END IF;
END $order$;

-- @@ 2026-12-19-4402-account-deletion-owner-rules-rollback.sql
-- 4403 builds on these rules.
DO $order$ BEGIN
 IF to_regprocedure('public.account_deletion_checks_ready()') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4403 before 4402'; END IF;
END $order$;

-- @@ 2026-12-17-4362-notification-atomic-delivery-rollback.sql
-- D2-5: applying 4362 and 4387 again would put 4387's function over 4400's. D2-6: an alert waiting for its retry is
-- sent by neither worker afterwards.
SET LOCAL lock_timeout = '5s';
DO $order$
DECLARE waiting bigint;
BEGIN
 IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.push_retry_queue'::regclass AND conname='push_retry_queue_status_check'
     AND position('accepted_unconfirmed' IN pg_get_constraintdef(oid))>0) THEN RAISE EXCEPTION 'Roll back 4400 before 4362'; END IF;
 LOCK TABLE public.push_retry_queue IN SHARE ROW EXCLUSIVE MODE;
 SELECT count(*) INTO waiting FROM public.push_retry_queue WHERE status IN ('queued','processing');
 IF waiting>0 THEN RAISE EXCEPTION 'rollback 4362 refused: % push retry(ies) still queued or processing',waiting; END IF;
END $order$;

-- @@ 2026-12-16-4341-event-menu-qualified-signals-resume.sql
-- D10-1: before COMMIT, so that a refusal also takes the grant back. Three definitions are the reviewed ones of
-- src/scripts/lib/migrationSqlBlocks.ts, two are the text of 4341.
DO $verify$
DECLARE target text; expected text;
BEGIN
 FOR target,expected IN SELECT * FROM (VALUES
   ('public.publish_event_menu(text,uuid,uuid,uuid,jsonb)','e52543893b2359f9401159641b0e380bb160b05ad167907325253848f61b4717'),
   ('public.read_event_menu_owner_4085(uuid,uuid,text,uuid,text,uuid[],jsonb,bigint)','1ebf9ebff8b305fd0d6aa2bbe0502934c9e2b64f427e47d2b0ecdff3baca7241'),
   ('public.read_discovery_menu_catalog(uuid,uuid,text,uuid,text,bigint,integer,integer)','d986f56ca2ea7067653235191aded2260fbad007e1b369f2c461eb813b403ded')
 ) AS patched(proc,digest) LOOP
   IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure(target)
     AND encode(sha256(convert_to(pg_get_functiondef(oid),'UTF8')),'hex')=expected
     AND NOT has_function_privilege('anon',oid,'EXECUTE') AND NOT has_function_privilege('authenticated',oid,'EXECUTE'))
   THEN RAISE EXCEPTION 'Unexpected event menu owner %',target; END IF;
 END LOOP;
 FOR target,expected IN SELECT * FROM (VALUES
   ('public.event_menu_qualified_signals(uuid[],bigint,bigint)','50d692b357c4eab5d69659f005598b73df9828908a1897a87de79c1c8b108d5d'),
   ('public.event_menu_stamp_evidence()','0df592cf9364e239ca7c8aba1905d37c7523b6121a93e77d56f547a288cacd4e')
 ) AS bodies(proc,digest) LOOP
   IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure(target) AND NOT prosecdef
     AND 'search_path=pg_catalog, public'=ANY(proconfig) AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')=expected
     AND NOT has_function_privilege('anon',oid,'EXECUTE') AND NOT has_function_privilege('authenticated',oid,'EXECUTE'))
   THEN RAISE EXCEPTION 'Unexpected event menu owner %',target; END IF;
 END LOOP;
END $verify$;
