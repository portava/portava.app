BEGIN;
-- The legacy history-off endpoint still deletes unlinked imports. A shared
-- occurrence has readers in another trip, so cancellation must keep its identity.
CREATE FUNCTION public.trip_cancel_linked_delete() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public AS $$
BEGIN
 IF EXISTS(SELECT FROM public.trip_reservation_links WHERE reservation=OLD.id) THEN
  UPDATE public.trip_reservations SET status='cancelled',cancelled_at=statement_timestamp(),updated_at=statement_timestamp()
   WHERE id=OLD.id AND status IS DISTINCT FROM 'cancelled';
  RETURN NULL;
 END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER trip_cancel_linked_delete BEFORE DELETE ON public.trip_reservations
 FOR EACH ROW WHEN (pg_trigger_depth()=0) EXECUTE FUNCTION public.trip_cancel_linked_delete();
REVOKE ALL ON FUNCTION public.trip_cancel_linked_delete() FROM PUBLIC,anon,authenticated,service_role;

-- An accepted replacement uses the source plan's current audience. Attendance
-- is never inferred from the creator of the proposal or the person applying it.
GRANT EXECUTE ON FUNCTION public.trip_reservation_participant(uuid,uuid) TO service_role;
DO $patch$
DECLARE body text:=pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);
 anchor text:=$needle$RETURNING id INTO v_item_id;
          EXCEPTION WHEN check_violation OR foreign_key_violation$needle$;
 addition text:=$addition$
            IF v_prop_payload->>'source'='replan' AND v_prop_payload ? 'replacement_for' THEN
DECLARE target uuid:=v_trip_id; actor uuid:=v_actor; added uuid:=v_item_id; p jsonb:=v_prop_payload;
 original public.trip_plan_items; people uuid[]; explicit_attendance boolean;
BEGIN
 SELECT * INTO original FROM public.trip_plan_items WHERE trip_id=target AND id=(p->>'replacement_for')::uuid AND removed_at IS NULL FOR SHARE;
 IF NOT FOUND OR original.privacy_scope IS NULL OR original.privacy_scope NOT IN ('crew','trip','friends_nearby','public') OR original.location_is_private IS DISTINCT FROM false THEN
  RAISE EXCEPTION 'replacement source unavailable' USING ERRCODE='23514';
 END IF;
 SELECT EXISTS(SELECT FROM public.trip_plan_participants WHERE plan_id=original.id) INTO explicit_attendance;
 WITH crew AS (SELECT user_id FROM public.trip_members WHERE trip_id=target UNION SELECT owner_id FROM public.trips WHERE id=target)
 SELECT array_agg(user_id ORDER BY user_id) INTO people FROM crew c
 WHERE public.trip_reservation_participant(c.user_id,target) AND
  (original.plan_scope<>'solo' OR c.user_id=original.creator_id) AND
  (original.plan_scope<>'subgroup' OR EXISTS(SELECT FROM public.trip_subgroups g JOIN public.trip_subgroup_members m ON m.subgroup_id=g.id
   WHERE g.trip_id=target AND g.state='active' AND g.id=original.subgroup_id AND m.user_id=c.user_id AND m.left_at IS NULL)) AND
  ((NOT explicit_attendance AND original.plan_scope<>'optional') OR EXISTS(SELECT FROM public.trip_plan_participants a
    WHERE a.plan_id=original.id AND a.user_id=c.user_id AND a.attendance_state IN ('going','maybe','interested')));
 IF people IS NULL OR to_jsonb(people) IS DISTINCT FROM p->'travelers' THEN
  RAISE EXCEPTION 'replacement travelers changed; review again' USING ERRCODE='23514';
 END IF;
 UPDATE public.trip_plan_items SET plan_scope=original.plan_scope,subgroup_id=original.subgroup_id,
  creator_id=CASE WHEN original.plan_scope='solo' THEN original.creator_id ELSE actor END,privacy_scope=original.privacy_scope,visibility=original.visibility WHERE id=added AND trip_id=target;
 INSERT INTO public.trip_plan_participants(plan_id,user_id,attendance_state)
 SELECT added,a.user_id,a.attendance_state FROM public.trip_plan_participants a WHERE a.plan_id=original.id
 AND public.trip_reservation_participant(a.user_id,target)
 ON CONFLICT(plan_id,user_id) DO UPDATE SET attendance_state=excluded.attendance_state;
            END;
            END IF;
$addition$;
BEGIN
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'expected one proposal add_plan branch'; END IF;
 EXECUTE replace(body,anchor,replace(anchor,'          EXCEPTION',addition||'          EXCEPTION'));
END $patch$;
COMMIT;
