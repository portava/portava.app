-- Recheck the reviewed start under the same locks as its existing transition.
-- p_scope is the API's authorized source, never supplied by the traveler.
-- The original unreviewed start, check-in, cancellation and Layover guard remain.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.safe_return_sessions'::regclass
    AND tgname='safe_return_capture_start' AND tgenabled IN ('O','A')) THEN
    RAISE EXCEPTION '4361 requires active Safe Return start receipts (4360)';
  END IF;
END $pre$;

CREATE FUNCTION public.start_reviewed_safe_return(
  p_session uuid, p_user uuid, p_review jsonb, p_scope jsonb, p_now timestamptz
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog AS $fn$
DECLARE
  timer public.safe_return_sessions;
  source_trip uuid := (p_scope->>'tripId')::uuid;
  contact_set jsonb;
  setup jsonb;
  n integer;
  at_start timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Reviewed start requires READ COMMITTED' USING ERRCODE='invalid_transaction_state';
  END IF;
  IF p_now IS NULL OR jsonb_typeof(p_scope) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_review->'contacts') IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
  -- Lock the parent before reading its contacts. An insertion also needs a
  -- key-share lock on this session. Deletes and permission edits lock the child.
  SELECT * INTO timer FROM public.safe_return_sessions
    WHERE id=p_session AND user_id=p_user AND status='pending' FOR UPDATE;
  IF NOT FOUND OR timer.updated_at IS DISTINCT FROM (p_review->>'updatedAt')::timestamptz
     OR timer.timer_end_at IS DISTINCT FROM (p_review->>'timerEndAt')::timestamptz
     OR timer.trip_id IS DISTINCT FROM (p_review->>'tripId')::uuid
     OR timer.plan_item_id IS DISTINCT FROM (p_review->>'planItemId')::uuid
     OR timer.subgroup_id IS DISTINCT FROM (p_scope->>'subgroupId')::uuid
     OR timer.escalation_level IS DISTINCT FROM (p_review->>'escalationLevel')::smallint
     OR timer.trusted_circle_enabled IS DISTINCT FROM (p_review->>'trustedCircleEnabled')::boolean
     OR timer.live_share_enabled IS DISTINCT FROM (p_review->>'liveShareEnabled')::boolean
     OR timer.notify_host_enabled IS DISTINCT FROM (p_review->>'notifyHostEnabled')::boolean
     OR timer.notify_trip_crew_enabled IS DISTINCT FROM (p_review->>'notifyTripCrewEnabled')::boolean
     THEN RETURN NULL; END IF;

  SELECT metadata INTO setup FROM public.safe_return_events
    WHERE session_id=p_session AND user_id=p_user AND event_type='session_created' FOR SHARE;
  n := jsonb_array_length(p_review->'contacts');
  IF n>10 OR setup->'contactsSaved' IS DISTINCT FROM to_jsonb(n)
     OR setup->'contactsRequested' IS DISTINCT FROM to_jsonb(n) THEN RETURN NULL; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'canReceiveLiveLocation',c.can_receive_live_location)
                             ORDER BY c.id::text),'[]') INTO contact_set
    FROM (SELECT id,can_receive_live_location FROM public.safe_return_contacts
           WHERE session_id=p_session ORDER BY id LIMIT 11 FOR SHARE) c;
  IF contact_set IS DISTINCT FROM (SELECT coalesce(jsonb_agg(v ORDER BY v->>'id'),'[]')
       FROM jsonb_array_elements(p_review->'contacts') v) THEN RETURN NULL; END IF;

  IF timer.trip_id IS NOT NULL AND timer.trip_id IS DISTINCT FROM source_trip THEN RETURN NULL; END IF;
  IF source_trip IS NOT NULL THEN
    -- A 2337 owner can have NO explicit membership. Lock that parent too,
    -- so an explicit membership cannot supersede the fallback while starting.
    PERFORM 1 FROM public.trips WHERE id=source_trip FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    PERFORM 1 FROM public.trip_members WHERE trip_id=source_trip AND user_id=p_user FOR SHARE;
    IF authz.is_accepted_trip_member(source_trip,p_user) IS NOT TRUE THEN RETURN NULL; END IF;
  END IF;
  IF timer.plan_item_id IS NOT NULL THEN
    -- Bind the exact plan already admitted by planScopeAdmitsViewer. Changes
    -- of creator, trip, visibility or selected audience require fresh review.
    PERFORM 1 FROM public.trip_plan_items
      WHERE id=timer.plan_item_id AND trip_id=source_trip AND removed_at IS NULL
        AND creator_id IS NOT DISTINCT FROM (p_scope->>'creatorId')::uuid
        AND privacy_scope::text = p_scope->>'privacy' FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF p_scope->>'privacy'='selected_participants' AND (p_scope->>'creatorId')::uuid IS DISTINCT FROM p_user THEN
      PERFORM 1 FROM public.trip_plan_item_audience
        WHERE trip_id=source_trip AND plan_item_id=timer.plan_item_id AND member_id=p_user
          AND added_by=(p_scope->>'creatorId')::uuid FOR SHARE;
      IF NOT FOUND THEN RETURN NULL; END IF;
    END IF;
  END IF;
  IF timer.subgroup_id IS NOT NULL THEN
    PERFORM 1 FROM public.feature_flags WHERE flag='trip_operational_projections_enabled' AND enabled FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    PERFORM 1 FROM public.trip_subgroups g JOIN public.trip_subgroup_members m ON m.subgroup_id=g.id
      WHERE g.id=timer.subgroup_id AND g.trip_id=source_trip AND g.state='active'
        AND m.user_id=p_user AND m.left_at IS NULL FOR SHARE OF g,m;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  PERFORM 1 FROM public.feature_flags WHERE flag='safe_return_enabled' AND enabled FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  at_start := greatest(clock_timestamp(),p_now);
  IF timer.timer_end_at IS NOT NULL AND timer.timer_end_at<=at_start THEN RETURN NULL; END IF;
  UPDATE public.safe_return_sessions SET status='active',timer_start_at=at_start,updated_at=at_start
    WHERE id=p_session AND user_id=p_user AND status='pending' RETURNING * INTO timer;
  RETURN to_jsonb(timer);
END
$fn$;
REVOKE ALL ON FUNCTION public.start_reviewed_safe_return(uuid,uuid,jsonb,jsonb,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.start_reviewed_safe_return(uuid,uuid,jsonb,jsonb,timestamptz) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
