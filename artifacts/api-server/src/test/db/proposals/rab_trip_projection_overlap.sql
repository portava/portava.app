-- PROPOSAL, not a migration. Unnumbered: whoever numbers the release gives it a number and a place after 4209, which
-- last defined public.rab_repair_trip_projection. Nothing applies this file except rabTripProjectionOverlap.db.test.ts.
--
-- A confirmed Buddy appointment of a trip did not reach that trip's plan when another confirmed plan overlapped it. Since
-- 2795 the kernel refuses such a plan with TRIP_TEMPORAL_CONFLICT unless the command says override_conflicts, and this
-- function did not say it. The refusal was stored as P0001 and asked again every minute, for ever.
--
-- What changes, all inside this one function:
--   1. ADD_PLAN and UPDATE_PLAN carry override_conflicts: true.
--   2. A refusal by the kernel stores the kernel's reason in last_error and answers 'refused' instead of 'retry'. It is
--      asked again every hour until the appointment is over, and then no more.
--   3. An unexpected error is as before: its SQLSTATE in last_error, 'retry', and a minute.
--
-- Appointments that are stuck now need no repair: they are still queued, and the next sweep adds them. That includes
-- appointments that are over by then.
--
-- It refuses to replace a definition other than 4209's or its own.
-- Rollback: rab_trip_projection_overlap.rollback.sql restores the function exactly.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF coalesce((SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=to_regprocedure('public.rab_repair_trip_projection(uuid)')),'')
    <> ALL (ARRAY['4778f4ceacd3c328d74625d5fdd70c092a552637066bdcdf1a5d47c361d34a59','fb3323bd340708efc2b5af68e848da674d37651dd77bd0d275f6e87943e92845']) THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (rab_trip_projection_overlap): rab_repair_trip_projection is not the definition this replaces'; END IF;
END $guard$;
CREATE OR REPLACE FUNCTION public.rab_repair_trip_projection(p_request uuid DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE link public.rab_trip_projections; b public.rent_buddy_bookings; kind text; payload jsonb; outcome jsonb; verified_end timestamptz; finish timestamptz;
BEGIN
  IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='trip_kernel_enabled' AND enabled) THEN RETURN 'owner_disabled'; END IF;
  SELECT * INTO link FROM public.rab_trip_projections WHERE pending AND retry_at<=now()
    AND (p_request IS NULL OR request_id=p_request) ORDER BY retry_at,request_id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 'idle'; END IF;
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=link.offer_id;
  IF b.rab_handoff_started_at IS NOT NULL THEN
    SELECT verified_at+make_interval(secs=>seconds) INTO verified_end FROM public.rab_rescue_meetups WHERE offer_id=b.id;
  END IF;
  finish:=coalesce(b.rab_assignment_ended_at,verified_end,b.rab_starts_at+b.duration_h*interval '1 hour');
  IF link.plan_item_id IS NULL AND NOT link.active THEN
    UPDATE public.rab_trip_projections SET pending=false WHERE request_id=link.request_id;
    RETURN 'released_before_projection';
  END IF;
  -- A booked appointment is a fact, not a wish: it stands beside whatever else is planned then. The kernel keeps both
  -- plans and records on the event which one it overlaps.
  IF link.plan_item_id IS NULL THEN
    kind:='ADD_PLAN';
    payload:=jsonb_build_object('title','Buddy appointment','category','activity','status','confirmed',
      'source_type','rent_buddy','source_id',link.request_id,'privacy_scope','private','visibility','members',
      'location_is_private',true,'day_date',b.booking_date,'starts_at',CASE WHEN b.rab_assignment_ended_at IS NOT NULL THEN b.started_at ELSE coalesce(b.rab_handoff_started_at,b.rab_starts_at) END,
      'ends_at',finish,'lock_type','fixed','override_conflicts',true);
  ELSE
    kind:='UPDATE_PLAN';
    payload:=jsonb_build_object('item_id',link.plan_item_id,'patch',jsonb_build_object(
      'title',CASE WHEN link.active THEN 'Buddy appointment' WHEN b.status='cancelled_by_buddy' THEN 'Buddy replacement needed' ELSE 'Buddy appointment cancelled' END,
      'status',CASE WHEN link.active THEN 'confirmed' WHEN b.status='cancelled_by_buddy' THEN 'tentative' ELSE 'cancelled' END,
      'day_date',CASE WHEN link.active THEN b.booking_date END,'starts_at',CASE WHEN link.active THEN CASE WHEN b.rab_assignment_ended_at IS NOT NULL THEN b.started_at ELSE coalesce(b.rab_handoff_started_at,b.rab_starts_at) END END,
      'ends_at',CASE WHEN link.active THEN finish END,
      'lock_type',CASE WHEN link.active THEN 'fixed' ELSE 'flexible' END),'override_conflicts',true);
  END IF;
  BEGIN
    outcome:=public.trip_kernel_execute(jsonb_build_object('command_id',gen_random_uuid(),'type',kind,'trip_id',link.trip_id,
      'actor_role','user','actor_user_id',b.traveler_id,'idempotency_key','rab/'||link.request_id||'/'||link.generation||'/'||link.active||CASE WHEN b.rab_assignment_ended_at IS NOT NULL THEN '/segment-end' WHEN b.rab_handoff_started_at IS NOT NULL THEN '/segment-start' ELSE '' END,
      'payload',payload));
    IF NOT coalesce((outcome->>'ok')::boolean,false) OR nullif(outcome->'result'->>'id','') IS NULL THEN
      RAISE EXCEPTION USING ERRCODE='RAB01',MESSAGE=coalesce(outcome->>'reason','TRIP_RECEIPT_MISSING');
    END IF;
    UPDATE public.rab_trip_projections SET plan_item_id=(outcome->'result'->>'id')::uuid,pending=false,last_error=NULL
      WHERE request_id=link.request_id;
  EXCEPTION WHEN SQLSTATE 'RAB01' THEN
    -- The kernel's answer stays the same until a person or a release changes something. Ask again every hour, and no
    -- more once the appointment is over. A later change of the booking queues it again.
    UPDATE public.rab_trip_projections SET last_error=SQLERRM,pending=coalesce(finish>now(),false),retry_at=now()+interval '1 hour'
      WHERE request_id=link.request_id;
    RETURN 'refused';
  WHEN OTHERS THEN
    UPDATE public.rab_trip_projections SET last_error=SQLSTATE,retry_at=now()+interval '1 minute' WHERE request_id=link.request_id;
    RETURN 'retry';
  END;
  RETURN 'applied';
END;
$$;
COMMIT;
