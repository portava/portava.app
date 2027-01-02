-- Group join and final departure share the call_sessions row lock. Join IDs
-- identify a connection, never grant access. Existing sessions retain NULL.
-- Deploy before the API. For rollback stop group writers, drain live rooms,
-- revoke both routines from service_role and retain join_id and all history.
BEGIN;
ALTER TABLE public.call_participants ADD COLUMN join_id uuid, ADD COLUMN join_id_required boolean NOT NULL DEFAULT false;

CREATE FUNCTION public.admit_group_call(
  p_call uuid, p_user uuid, p_join uuid, p_role text,
  p_seen_status text, p_seen_role text, p_seen_join uuid, p_versioned boolean
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  s public.call_sessions%ROWTYPE;
  member public.call_participants%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.call_sessions WHERE id = p_call FOR UPDATE;
  IF NOT FOUND OR s.call_type <> 'group_voice' OR s.context_type NOT IN ('event','trip_crew')
     OR s.status <> 'active' OR s.ended_at IS NOT NULL THEN RETURN 'room_terminated'; END IF;
  IF p_versioned IS NULL OR p_join IS NULL OR p_user IS NULL OR p_role IS NULL OR
     (s.context_type='event' AND p_role NOT IN ('listener','speaker','host','cohost')) OR
     (s.context_type='trip_crew' AND p_role NOT IN ('participant','host')) THEN RETURN 'changed'; END IF;

  SELECT * INTO member FROM public.call_participants
    WHERE call_id=p_call AND user_id=p_user FOR UPDATE;
  IF FOUND THEN
    IF member.status='removed' THEN RETURN 'removed_from_room'; END IF;
    IF member.status NOT IN ('joined','left','missed','invited','ringing')
       OR (member.status,member.role,member.join_id) IS DISTINCT FROM (p_seen_status,p_seen_role,p_seen_join)
       OR (p_role='speaker' AND member.role <> 'speaker')
    THEN RETURN 'changed'; END IF;
    UPDATE public.call_participants
       SET status='joined', join_id=p_join, join_id_required=p_versioned, joined_at=clock_timestamp(), left_at=NULL, role=p_role,
           hand_raised_at=CASE WHEN member.status='joined' AND p_role='listener' THEN member.hand_raised_at END
     WHERE id=member.id;
  ELSE
    IF p_role='speaker' OR p_seen_status IS NOT NULL OR p_seen_role IS NOT NULL OR p_seen_join IS NOT NULL THEN RETURN 'changed'; END IF;
    INSERT INTO public.call_participants(call_id,user_id,role,status,joined_at,join_id,join_id_required)
      VALUES(p_call,p_user,p_role,'joined',clock_timestamp(),p_join,p_versioned)
      ON CONFLICT(call_id,user_id) DO NOTHING;
    IF NOT FOUND THEN RETURN 'changed'; END IF;
  END IF;
  RETURN 'joined';
END $$;

-- The application state machine still decides the transition and performs
-- teardown and history publication only when this compare-and-set wins.
CREATE FUNCTION public.end_empty_group_call(p_call uuid,p_ended timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM 1 FROM public.call_sessions WHERE id=p_call AND call_type='group_voice'
    AND context_type IN ('event','trip_crew') AND status='active' AND ended_at IS NULL FOR UPDATE;
  IF NOT FOUND OR p_ended IS NULL THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM public.call_participants WHERE call_id=p_call AND status='joined')
    THEN RETURN false; END IF;
  UPDATE public.call_sessions SET status='ended',ended_at=p_ended,updated_at=clock_timestamp() WHERE id=p_call;
  RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION public.admit_group_call(uuid,uuid,uuid,text,text,text,uuid,boolean),
  public.end_empty_group_call(uuid,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admit_group_call(uuid,uuid,uuid,text,text,text,uuid,boolean),
  public.end_empty_group_call(uuid,timestamptz) TO service_role;

-- Preserve the existing 2199 identity-only helper and the historical read
-- path. A past seat must not authorize the rest of a live group roster.
CREATE OR REPLACE FUNCTION authz.viewer_in_call(p_call_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.call_participants cp JOIN public.call_sessions s ON s.id=cp.call_id
    WHERE cp.call_id=p_call_id AND cp.user_id=auth.uid()
      AND (s.call_type <> 'group_voice' OR s.status NOT IN ('active','ringing') OR cp.status='joined')
  )
$$;
DO $$
DECLARE f regprocedure;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.admit_group_call(uuid,uuid,uuid,text,text,text,uuid,boolean)'::regprocedure,
    'public.end_empty_group_call(uuid,timestamptz)'::regprocedure] LOOP
    IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE')
       OR NOT has_function_privilege('service_role',f,'EXECUTE') THEN RAISE EXCEPTION 'Invalid group call permissions'; END IF;
  END LOOP;
  IF NOT has_function_privilege('authenticated','authz.viewer_in_call(uuid)','EXECUTE')
    THEN RAISE EXCEPTION 'Call membership policy unavailable'; END IF;
END $$;
COMMIT;
