-- Restores public.rab_repair_trip_projection as 4209 left it, and with it the endless retries. Appointments already
-- entered beside another plan stay in the trip. One that was given up stays given up until something queues it again.
-- It refuses to replace a definition other than that file's or the one it restores.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF coalesce((SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=to_regprocedure('public.rab_repair_trip_projection(uuid)')),'')
    <> ALL (ARRAY['4778f4ceacd3c328d74625d5fdd70c092a552637066bdcdf1a5d47c361d34a59','0d44dccb5a60f6a4adb7c9ae6bba68d8ca0447c190c6d7debf484063586a641c']) THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (rab_appointment_overlap): rab_repair_trip_projection was redefined since'; END IF;
END $guard$;
CREATE OR REPLACE FUNCTION public.rab_repair_trip_projection(p_request uuid DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE link public.rab_trip_projections; b public.rent_buddy_bookings; kind text; payload jsonb; outcome jsonb; verified_end timestamptz;
BEGIN
  IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='trip_kernel_enabled' AND enabled) THEN RETURN 'owner_disabled'; END IF;
  SELECT * INTO link FROM public.rab_trip_projections WHERE pending AND retry_at<=now()
    AND (p_request IS NULL OR request_id=p_request) ORDER BY retry_at,request_id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 'idle'; END IF;
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=link.offer_id;
  IF b.rab_handoff_started_at IS NOT NULL THEN
    SELECT verified_at+make_interval(secs=>seconds) INTO verified_end FROM public.rab_rescue_meetups WHERE offer_id=b.id;
  END IF;
  IF link.plan_item_id IS NULL AND NOT link.active THEN
    UPDATE public.rab_trip_projections SET pending=false WHERE request_id=link.request_id;
    RETURN 'released_before_projection';
  END IF;
  IF link.plan_item_id IS NULL THEN
    kind:='ADD_PLAN';
    payload:=jsonb_build_object('title','Buddy appointment','category','activity','status','confirmed',
      'source_type','rent_buddy','source_id',link.request_id,'privacy_scope','private','visibility','members',
      'location_is_private',true,'day_date',b.booking_date,'starts_at',CASE WHEN b.rab_assignment_ended_at IS NOT NULL THEN b.started_at ELSE coalesce(b.rab_handoff_started_at,b.rab_starts_at) END,
      'ends_at',coalesce(b.rab_assignment_ended_at,verified_end,b.rab_starts_at+b.duration_h*interval '1 hour'),'lock_type','fixed');
  ELSE
    kind:='UPDATE_PLAN';
    payload:=jsonb_build_object('item_id',link.plan_item_id,'patch',jsonb_build_object(
      'title',CASE WHEN link.active THEN 'Buddy appointment' WHEN b.status='cancelled_by_buddy' THEN 'Buddy replacement needed' ELSE 'Buddy appointment cancelled' END,
      'status',CASE WHEN link.active THEN 'confirmed' WHEN b.status='cancelled_by_buddy' THEN 'tentative' ELSE 'cancelled' END,
      'day_date',CASE WHEN link.active THEN b.booking_date END,'starts_at',CASE WHEN link.active THEN CASE WHEN b.rab_assignment_ended_at IS NOT NULL THEN b.started_at ELSE coalesce(b.rab_handoff_started_at,b.rab_starts_at) END END,
      'ends_at',CASE WHEN link.active THEN coalesce(b.rab_assignment_ended_at,verified_end,b.rab_starts_at+b.duration_h*interval '1 hour') END,
      'lock_type',CASE WHEN link.active THEN 'fixed' ELSE 'flexible' END));
  END IF;
  BEGIN
    outcome:=public.trip_kernel_execute(jsonb_build_object('command_id',gen_random_uuid(),'type',kind,'trip_id',link.trip_id,
      'actor_role','user','actor_user_id',b.traveler_id,'idempotency_key','rab/'||link.request_id||'/'||link.generation||'/'||link.active||CASE WHEN b.rab_assignment_ended_at IS NOT NULL THEN '/segment-end' WHEN b.rab_handoff_started_at IS NOT NULL THEN '/segment-start' ELSE '' END,
      'payload',payload));
    IF NOT coalesce((outcome->>'ok')::boolean,false) OR nullif(outcome->'result'->>'id','') IS NULL THEN
      RAISE EXCEPTION 'Trip owner refused projection: %',coalesce(outcome->>'reason','missing receipt');
    END IF;
    UPDATE public.rab_trip_projections SET plan_item_id=(outcome->'result'->>'id')::uuid,pending=false,last_error=NULL
      WHERE request_id=link.request_id;
  EXCEPTION WHEN OTHERS THEN
    UPDATE public.rab_trip_projections SET last_error=SQLSTATE,retry_at=now()+interval '1 minute' WHERE request_id=link.request_id;
    RETURN 'retry';
  END;
  RETURN 'applied';
END;
$$;
DELETE FROM public.schema_migration_ledger WHERE filename='4416_rab_appointment_overlap.sql';
COMMIT;
