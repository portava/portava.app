-- Rollback of artifacts/api-server/src/migrations/4473_trip_places_under_the_lock.sql.
--
-- It takes the check of trip_members and trip_legacy_role_change away, and the two parts of 4473 out of the trip kernel. It leaves the rest of the
-- kernel as it is, also what a later update changed elsewhere in it. The server may run on: it asks the same questions before it sends a command. The faults
-- come back with this: somebody can get a place or an invitation on a trip that is cancelled at the same moment, removing
-- somebody who has just left deletes the record of it, and an upheld appeal does not give back a place on a trip that has
-- not begun. On a trip that is over by its dates, while a live state is stored, it gives back the whole place again and not only the record.
-- It refuses when a part is no longer the text of 4473: a later update changed it, undo that one first.
--
-- No row is changed. A place given back while 4473 was in force stays. Afterwards 4473 can be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $rollback$
DECLARE
  definition text;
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
  definition := pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);
  IF position('-- 4473 ' IN definition) = 0 THEN RAISE EXCEPTION '4473 is not installed'; END IF;
  IF array_length(string_to_array(definition, places), 1) <> 2 OR array_length(string_to_array(definition, live_now), 1) <> 2 THEN
    RAISE EXCEPTION 'trip_kernel_execute does not hold the text of 4473: undo what changed it later first';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.trip_members_place_still_open()')) IS DISTINCT FROM '368ce6a50683824c378324b08e9ba362' THEN
    RAISE EXCEPTION 'trip_members_place_still_open does not hold the text of 4473: undo what changed it later first';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.trip_legacy_role_change(uuid,uuid,uuid,text,jsonb)')) IS DISTINCT FROM 'd419490f6b4f248d0b97dc4caeb39966' THEN
    RAISE EXCEPTION 'trip_legacy_role_change does not hold the text of 4473: undo what changed it later first';
  END IF;
  EXECUTE replace(replace(definition, places, ''), live_now, live_before);
END
$rollback$;
DROP TRIGGER trip_members_place_guard ON public.trip_members;
DROP FUNCTION public.trip_members_place_still_open();
DROP FUNCTION public.trip_legacy_role_change(uuid,uuid,uuid,text,jsonb);

DO $post$
DECLARE definition text := pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4473_trip_places_under_the_lock.sql';
  END IF;
  IF position('-- 4473 ' IN definition) > 0 OR position('''planning'', ''active'', ''upcoming''' IN definition) > 0 THEN
    RAISE EXCEPTION 'the rollback of 4473 did not put the earlier text back';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
