BEGIN;
-- 4326. The flag-off handlers cannot commit two PostgREST writes atomically.
-- Keep the original membership mutation and leave version/event ownership
-- with the kernel. Only the API service can submit the server-read review.
CREATE FUNCTION public.trip_legacy_invitation_response(
  p_trip uuid, p_actor uuid, p_target uuid, p_action text, p_review jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  t public.trips%ROWTYPE;
  m public.trip_members%ROWTYPE;
  conflict CONSTANT jsonb := '{"ok":false,"reason":"invitation_changed"}';
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('accept','decline','cancel')
     OR p_actor IS NULL OR p_target IS NULL
     OR (p_review ?& ARRAY['host','created_at','status']) IS NOT TRUE THEN
    RETURN conflict;
  END IF;

  -- Same lock order and pending-invitation contract as 4325. A pending
  -- invitation may have status 'accepted' from the historical default.
  SELECT * INTO t FROM public.trips WHERE id=p_trip FOR UPDATE;
  IF NOT FOUND OR t.owner_id IS NULL OR t.owner_id=p_target
     OR p_review->>'host' IS DISTINCT FROM t.owner_id::text
     OR p_actor <> (CASE WHEN p_action='cancel' THEN t.owner_id ELSE p_target END) THEN
    RETURN conflict;
  END IF;
  SELECT * INTO m FROM public.trip_members WHERE trip_id=p_trip AND user_id=p_target FOR UPDATE;
  IF NOT FOUND OR m.role IS DISTINCT FROM 'invited'
     OR coalesce(m.status,'accepted') NOT IN ('invited','accepted')
     OR m.status IS DISTINCT FROM (p_review->>'status')
     OR m.created_at IS DISTINCT FROM (p_review->>'created_at')::timestamptz THEN
    RETURN conflict;
  END IF;

  IF p_action='accept' THEN
    IF t.status::text IN ('completed','archived','cancelled')
       OR t.end_date < (clock_timestamp() AT TIME ZONE coalesce(
            (SELECT name FROM pg_catalog.pg_timezone_names WHERE name=t.timezone),'UTC'))::date
       OR EXISTS (SELECT FROM public.blocks
          WHERE (blocker_id,blocked_id) IN ((t.owner_id,p_target),(p_target,t.owner_id)))
       OR EXISTS (SELECT FROM public.trust_restrictions WHERE lifted_at IS NULL
          AND (expires_at IS NULL OR expires_at>clock_timestamp())
          AND ((user_id=t.owner_id AND restriction_type='hosting')
            OR (user_id=p_target AND restriction_type='private_plan_access'
                AND coalesce(t.visibility::text,'private') IN ('private','invite')))) THEN
      RETURN conflict;
    END IF;
    UPDATE public.trip_members SET role='member',status='accepted'
      WHERE trip_id=p_trip AND user_id=p_target;
  ELSE
    DELETE FROM public.trip_members WHERE trip_id=p_trip AND user_id=p_target;
  END IF;
  IF NOT FOUND THEN RETURN conflict; END IF;

  IF p_action='decline' THEN
    -- Raising propagates through the whole call, rolling back the deletion.
    BEGIN
      INSERT INTO public.user_interaction_cooldowns AS c(user_id,target_user_id,cooldown_type,expires_at)
        VALUES(t.owner_id,p_target,'trip_invite',clock_timestamp()+interval '48 hours')
      ON CONFLICT (user_id,target_user_id,cooldown_type) DO UPDATE
        SET expires_at=greatest(c.expires_at,excluded.expires_at);
      IF NOT FOUND THEN RAISE EXCEPTION 'waiting period not recorded'; END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION USING ERRCODE='P4326', MESSAGE='Could not record the invitation waiting period';
    END;
  END IF;
  RETURN jsonb_build_object('ok',true,'user_id',p_target,'action',p_action,'trip_id',p_trip);
END;
$$;
REVOKE ALL ON FUNCTION public.trip_legacy_invitation_response(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_legacy_invitation_response(uuid,uuid,uuid,text,jsonb) TO service_role;
COMMIT;
