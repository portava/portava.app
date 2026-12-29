-- Decisions about a place on a trip that are now taken under the lock of the trip. Tested by
-- src/test/db/tripPlaceDecisions.db.test.ts. Applied nowhere.
--
-- The server reads the trip and the person, and sends the command afterwards. What changed in between was not looked at:
--
-- 1  A place or an invitation on a trip that was cancelled, completed or archived in between. INVITE_PARTICIPANT,
--    ADD_PARTICIPANT, JOIN_VIA_LINK, and SET_PARTICIPANT_ROLE when it makes a member of somebody who was only invited, now
--    answer TRIP_LIFECYCLE_ENDED for such a trip. The last day is not asked here: the server did that a moment before, and
--    an edit of the dates stores the state as well.
-- 2  The same commands across a block between the organizer and that person, stored in between. They answer
--    TRIP_AUTH_NOT_INVITED, the word ACCEPT_INVITE uses for it, which does not say that there is a block.
-- 3  Removing somebody who had just left. The record that they left was deleted, and with it the rule that they come back
--    only by a new invitation. REMOVE_PARTICIPANT now answers TRIP_PARTICIPANT_CHANGED. Cancelling an invitation names the
--    invitation and works as before.
-- 4  The restoration after an upheld appeal did not know a trip that has not begun: 'upcoming' is a live trip like 'planning'.
--    Nor did it know a trip that is over by its dates while a live state is still stored. On a trip that has ended only its
--    record is given back, so the server asks for that, and it is accepted now. An earlier server asks for the whole place,
--    and gets it as before.
--
-- With trip_kernel_enabled off the server writes the row itself. A trigger on trip_members then asks 1 and 2 for a new row,
-- as 4470 does for a link that closed: it refuses with trip_ended or trip_place_refused. It is asked only for a row that the
-- server writes and that gives somebody a place or an invitation. The organizer's own row is not asked, nor a place that an
-- appeal gives back: the kernel decides about that one. A role for somebody who has a row already goes through
-- trip_legacy_role_change. A trigger would be too late there: an update holds the member before it asks for the trip, and
-- an acceptance at that moment holds the trip and asks for the member.
--
-- The kernel is changed at two places and nowhere else. Each must be there exactly once, or nothing is written; what other
-- updates did to the rest of the function is left alone. No row is changed: a place that somebody has on an ended trip
-- stays. An earlier server works on with it, tells the first and the third case as something that was not saved, and
-- changes a role without the kernel as before.
-- Safe to run again. Rollback: db/rollback/2026-12-28-4473-trip-places-under-the-lock-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $migration$
DECLARE
  definition text;
  applies constant text := '    -- Apply. Each branch validates fully BEFORE its first write.';
  live_before constant text := $old$ELSIF v_trip.status::text IN ('planning', 'active') THEN
          IF v_rst_access <> 'membership' THEN$old$;
  live_now constant text := $new$ELSIF v_trip.status::text IN ('planning', 'active', 'upcoming') THEN
          -- 4473: or its record, when the last day is over and no state was stored for that.
          IF v_rst_access <> 'membership' AND (v_trip.end_date IS NULL OR v_trip.end_date >= (clock_timestamp() AT TIME ZONE coalesce(
               (SELECT name FROM pg_catalog.pg_timezone_names WHERE name = v_trip.timezone), 'UTC'))::date) THEN$new$;
  places constant text := $new$    -- 4473 begin. What the route read may be older than this lock.
    IF v_type IN ('INVITE_PARTICIPANT','ADD_PARTICIPANT','JOIN_VIA_LINK','SET_PARTICIPANT_ROLE','REMOVE_PARTICIPANT') THEN
      v_subject := CASE v_type WHEN 'JOIN_VIA_LINK' THEN v_actor ELSE (v_payload->>'user_id')::uuid END;
      SELECT * INTO v_member FROM public.trip_members WHERE trip_id = v_trip_id AND user_id = v_subject FOR UPDATE;
      IF v_type = 'REMOVE_PARTICIPANT' THEN
        IF v_member.status = 'left' AND NOT (v_payload ? 'invitation') THEN
          RETURN jsonb_build_object('ok', false, 'reason', 'TRIP_PARTICIPANT_CHANGED', 'contract_version', 2);
        END IF;
      ELSIF v_type <> 'SET_PARTICIPANT_ROLE' OR (v_member.role = 'invited' AND v_payload->>'role' <> 'invited') THEN
        IF v_trip.status::text IN ('completed', 'archived', 'cancelled') THEN
          RETURN jsonb_build_object('ok', false, 'reason', 'TRIP_LIFECYCLE_ENDED', 'contract_version', 2);
        END IF;
        IF EXISTS (SELECT FROM public.blocks
             WHERE (blocker_id, blocked_id) IN ((v_trip.owner_id, v_subject), (v_subject, v_trip.owner_id))) THEN
          RETURN jsonb_build_object('ok', false, 'reason', 'TRIP_AUTH_NOT_INVITED', 'contract_version', 2);
        END IF;
      END IF;
    END IF;
    -- 4473 end
$new$;
BEGIN
  IF to_regprocedure('public.trip_kernel_execute(jsonb)') IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4473): the trip kernel is not installed'; END IF;
  definition := pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);

  IF position('-- 4473 ' IN definition) = 0 THEN
    IF array_length(string_to_array(definition, applies), 1) <> 2 THEN RAISE EXCEPTION 'PRECONDITION FAILED (4473): trip_kernel_execute is not a text this file knows (where the branches begin)'; END IF;
    definition := replace(definition, applies, places || applies);
  ELSIF array_length(string_to_array(definition, places), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4473): trip_kernel_execute is not a text this file knows (another check marked 4473)';
  END IF;

  IF array_length(string_to_array(definition, live_now), 1) <> 2 THEN
    IF array_length(string_to_array(definition, live_before), 1) <> 2 THEN RAISE EXCEPTION 'PRECONDITION FAILED (4473): trip_kernel_execute is not a text this file knows (the live trips of a restoration)'; END IF;
    definition := replace(definition, live_before, live_now);
  END IF;

  IF definition <> pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure) THEN EXECUTE definition; END IF;
END
$migration$;
REVOKE ALL ON FUNCTION public.trip_kernel_execute(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trip_kernel_execute(jsonb) TO service_role;

-- ── The same for a row that is written without the kernel ────────────────────
DO $guard$
DECLARE installed text := (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.trip_members_place_still_open()'));
BEGIN
  IF installed <> '368ce6a50683824c378324b08e9ba362' THEN RAISE EXCEPTION 'PRECONDITION FAILED (4473): trip_members_place_still_open is not a text this file knows'; END IF;
END
$guard$;
CREATE OR REPLACE FUNCTION public.trip_members_place_still_open()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t record;
BEGIN
  SELECT owner_id,status::text AS status INTO t FROM public.trips WHERE id=NEW.trip_id FOR UPDATE;
  IF t.status IN ('completed','archived','cancelled') THEN
    RAISE EXCEPTION 'trip_ended' USING ERRCODE='P0001',DETAIL='the trip ended while a place on it was being given';
  END IF;
  IF EXISTS (SELECT FROM public.blocks WHERE (blocker_id,blocked_id) IN ((t.owner_id,NEW.user_id),(NEW.user_id,t.owner_id))) THEN
    RAISE EXCEPTION 'trip_place_refused' USING ERRCODE='P0001',DETAIL='this place cannot be given';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.trip_members_place_still_open() FROM PUBLIC,anon,authenticated;
-- The name comes after trip_members_max_members_guard, which locks the trip as well.
DROP TRIGGER IF EXISTS trip_members_place_guard ON public.trip_members;
CREATE TRIGGER trip_members_place_guard BEFORE INSERT ON public.trip_members FOR EACH ROW
  WHEN (current_user='service_role' AND NEW.role<>'owner' AND NEW.status='accepted' AND NEW.permissions->>'access' IS NULL)
  EXECUTE FUNCTION public.trip_members_place_still_open();

-- ── The organizer gives a role without the kernel ────────────────────────────
DO $guard$
DECLARE installed text := (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.trip_legacy_role_change(uuid,uuid,uuid,text,jsonb)'));
BEGIN
  IF installed <> 'd419490f6b4f248d0b97dc4caeb39966' THEN RAISE EXCEPTION 'PRECONDITION FAILED (4473): trip_legacy_role_change is not a text this file knows'; END IF;
END
$guard$;
CREATE OR REPLACE FUNCTION public.trip_legacy_role_change(p_trip uuid,p_host uuid,p_person uuid,p_role text,p_seen jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  t public.trips%ROWTYPE;
  m public.trip_members%ROWTYPE;
BEGIN
  -- The order of every membership write: trip, then member.
  SELECT * INTO t FROM public.trips WHERE id=p_trip FOR UPDATE;
  SELECT * INTO m FROM public.trip_members WHERE trip_id=p_trip AND user_id=p_person FOR UPDATE;
  IF m.user_id IS NULL OR t.owner_id IS DISTINCT FROM p_host OR m.user_id=t.owner_id
     OR p_role IS NULL OR p_role NOT IN ('member','invited') OR (p_seen ?& ARRAY['role','status','created_at']) IS NOT TRUE
     OR m.status IS DISTINCT FROM (p_seen->>'status') OR m.created_at IS DISTINCT FROM (p_seen->>'created_at')::timestamptz
     OR (m.role::text IS DISTINCT FROM (p_seen->>'role') AND m.role::text<>p_role) THEN
    RETURN '{"ok":false,"reason":"TRIP_PARTICIPANT_CHANGED"}'::jsonb;
  END IF;
  IF m.role='invited' AND p_role<>'invited' THEN
    IF t.status::text IN ('completed','archived','cancelled') THEN RETURN '{"ok":false,"reason":"TRIP_LIFECYCLE_ENDED"}'::jsonb; END IF;
    IF EXISTS (SELECT FROM public.blocks WHERE (blocker_id,blocked_id) IN ((t.owner_id,p_person),(p_person,t.owner_id))) THEN
      RETURN '{"ok":false,"reason":"TRIP_AUTH_NOT_INVITED"}'::jsonb;
    END IF;
  END IF;
  UPDATE public.trip_members SET role=p_role::public.member_role WHERE trip_id=p_trip AND user_id=p_person;
  RETURN '{"ok":true}'::jsonb;
END;
$$;
REVOKE ALL ON FUNCTION public.trip_legacy_role_change(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_legacy_role_change(uuid,uuid,uuid,text,jsonb) TO service_role;

DO $post$
DECLARE definition text := pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);
BEGIN
  IF array_length(string_to_array(definition, '-- 4473 begin'), 1) <> 2 OR array_length(string_to_array(definition, '-- 4473 end'), 1) <> 2
     OR position('''planning'', ''active'', ''upcoming''' IN definition) = 0 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4473): the kernel was not written as expected';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) g
       WHERE f.oid = 'public.trip_kernel_execute(jsonb)'::regprocedure AND g.grantee NOT IN (f.proowner, 'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4473): only the server may run the kernel';
  END IF;
  IF has_function_privilege('anon', 'public.trip_members_place_still_open()', 'EXECUTE') OR has_function_privilege('authenticated', 'public.trip_members_place_still_open()', 'EXECUTE')
     OR (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.trip_members'::regclass AND tgfoid = 'public.trip_members_place_still_open()'::regprocedure AND tgenabled = 'O') <> 1 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4473): the check of a row on trip_members is not there as expected';
  END IF;
  IF has_function_privilege('anon', 'public.trip_legacy_role_change(uuid,uuid,uuid,text,jsonb)', 'EXECUTE') OR has_function_privilege('authenticated', 'public.trip_legacy_role_change(uuid,uuid,uuid,text,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.trip_legacy_role_change(uuid,uuid,uuid,text,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4473): only the server may change a role';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
