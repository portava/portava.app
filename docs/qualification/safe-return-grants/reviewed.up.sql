-- Fixture proposal only. Lock and index from the original one-open-grant proposal.
-- Do not install over its four-argument function. No automatic replacement policy.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.safe_return_live_shares IN SHARE ROW EXCLUSIVE MODE;
DO $check$
BEGIN
  IF to_regprocedure('public.safe_return_start_live_share(uuid,uuid,uuid,integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'Remove the experimental four-argument start before evaluating this variant';
  END IF;
END
$check$;

-- Existing duplicates: keep the newest, stop the rest. One-way on purpose; see the rollback.
WITH ranked AS (
  SELECT id, row_number() OVER (
           PARTITION BY session_id, recipient_contact_id ORDER BY started_at DESC, id DESC) AS n
  FROM public.safe_return_live_shares
  WHERE status = 'active' AND recipient_contact_id IS NOT NULL
), retired AS (
UPDATE public.safe_return_live_shares s
SET status = 'stopped', stopped_at = now()
FROM ranked r
WHERE r.id = s.id AND r.n > 1
RETURNING s.id, s.user_id, s.session_id, s.stopped_at
)
INSERT INTO public.safe_return_events(session_id,user_id,event_type,metadata,created_at)
SELECT session_id,user_id,'live_share_stopped',jsonb_build_object('shareId',id,'reason','duplicate'),stopped_at
FROM retired;

CREATE UNIQUE INDEX srls_one_active_per_contact
  ON public.safe_return_live_shares (session_id, recipient_contact_id)
  WHERE status = 'active' AND recipient_contact_id IS NOT NULL;

-- The existing start event doubles as the immutable receipt for this session.
CREATE UNIQUE INDEX sre_live_share_start_request
  ON public.safe_return_events(session_id,user_id,(metadata->>'requestId'))
  WHERE event_type='live_share_started' AND metadata ? 'requestId';

CREATE FUNCTION public.safe_return_start_live_share(
  p_session_id uuid, p_user_id uuid, p_contact_id uuid, p_minutes integer,
  p_recipient uuid, p_request_id uuid, p_previous uuid
) RETURNS TABLE (outcome text, share public.safe_return_live_shares)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  v_session public.safe_return_sessions;
  v_contact public.safe_return_contacts;
  v_share public.safe_return_live_shares;
  receipt jsonb;
  terms jsonb;
  at_start timestamptz;
  terminal_event text;
BEGIN
  IF p_request_id IS NULL OR p_minutes IS NULL OR p_minutes NOT BETWEEN 5 AND 240 THEN
    RAISE EXCEPTION 'Expected request id and duration in 5..240 minutes' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_session FROM public.safe_return_sessions
   WHERE id=p_session_id AND user_id=p_user_id FOR UPDATE;
  IF NOT FOUND OR v_session.status NOT IN ('pending','active','missed') THEN
    RETURN QUERY SELECT 'session_closed'::text,NULL::public.safe_return_live_shares; RETURN;
  END IF;
  IF NOT v_session.live_share_enabled THEN
    RETURN QUERY SELECT 'not_enabled'::text,NULL::public.safe_return_live_shares; RETURN;
  END IF;
  SELECT * INTO v_contact FROM public.safe_return_contacts
   WHERE id=p_contact_id AND session_id=p_session_id FOR SHARE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'contact_not_found'::text,NULL::public.safe_return_live_shares; RETURN;
  END IF;
  IF NOT v_contact.can_receive_live_location OR v_contact.contact_user_id IS DISTINCT FROM p_recipient THEN
    RETURN QUERY SELECT 'not_permitted'::text,NULL::public.safe_return_live_shares; RETURN;
  END IF;
  PERFORM 1 FROM public.feature_flags WHERE flag='safe_return_enabled' AND enabled FOR SHARE;
  IF NOT FOUND THEN RETURN QUERY SELECT 'not_enabled'::text,NULL::public.safe_return_live_shares; RETURN; END IF;
  PERFORM 1 FROM public.feature_flags WHERE flag='safe_return_live_share_enabled' AND enabled FOR SHARE;
  IF NOT FOUND THEN RETURN QUERY SELECT 'not_enabled'::text,NULL::public.safe_return_live_shares; RETURN; END IF;

  terms := jsonb_build_object('requestId',p_request_id,'recipientUserId',p_recipient,'contactId',p_contact_id,
                              'durationMinutes',p_minutes,'previousShareId',p_previous);
  SELECT metadata INTO receipt FROM public.safe_return_events
    WHERE session_id=p_session_id AND user_id=p_user_id AND event_type='live_share_started'
      AND metadata ? 'requestId' AND metadata->>'requestId'=p_request_id::text;
  IF FOUND THEN
    IF NOT receipt @> terms THEN
      RETURN QUERY SELECT 'request_changed'::text,NULL::public.safe_return_live_shares; RETURN;
    END IF;
    SELECT * INTO v_share FROM public.safe_return_live_shares
      WHERE id=(receipt->>'shareId')::uuid AND session_id=p_session_id AND user_id=p_user_id
        AND recipient_contact_id=p_contact_id AND recipient_user_id IS NOT DISTINCT FROM p_recipient
        AND status='active' FOR SHARE;
    IF NOT FOUND OR v_share.expires_at IS NULL OR v_share.expires_at < clock_timestamp() THEN
      RETURN QUERY SELECT 'ended'::text,NULL::public.safe_return_live_shares; RETURN;
    END IF;
    RETURN QUERY SELECT 'replayed'::text,v_share; RETURN;
  END IF;

  SELECT * INTO v_share FROM public.safe_return_live_shares
    WHERE session_id=p_session_id AND recipient_contact_id=p_contact_id AND status='active' FOR UPDATE;
  at_start := clock_timestamp();
  IF p_previous IS NOT NULL AND (v_share.id IS DISTINCT FROM p_previous OR v_share.user_id IS DISTINCT FROM p_user_id
      OR v_share.recipient_user_id IS DISTINCT FROM p_recipient OR v_share.expires_at < at_start) THEN
    RETURN QUERY SELECT 'grant_changed'::text,NULL::public.safe_return_live_shares; RETURN;
  END IF;
  IF v_share.id IS NOT NULL THEN
    IF v_share.expires_at < at_start THEN
      terminal_event := 'live_share_expired';
      UPDATE public.safe_return_live_shares SET status='expired' WHERE id=v_share.id AND status='active';
    ELSIF p_previous IS NULL THEN
      -- Leave both product options open. Require a new review before replacement.
      RETURN QUERY SELECT 'open_share'::text,NULL::public.safe_return_live_shares; RETURN;
    ELSE
      terminal_event := 'live_share_stopped';
      UPDATE public.safe_return_live_shares SET status='stopped', stopped_at=at_start
        WHERE id=v_share.id AND status='active';
    END IF;
    IF NOT FOUND THEN RAISE EXCEPTION 'Previous grant changed'; END IF;
    INSERT INTO public.safe_return_events(session_id,user_id,event_type,metadata,created_at)
    VALUES(p_session_id,v_share.user_id,terminal_event,jsonb_build_object('shareId',v_share.id),at_start);
    IF NOT FOUND THEN RAISE EXCEPTION 'Missing prior grant receipt'; END IF;
    at_start := greatest(clock_timestamp(),at_start + interval '1 microsecond');
  END IF;
  INSERT INTO public.safe_return_live_shares
    (session_id,user_id,recipient_user_id,recipient_contact_id,started_at,created_at,expires_at)
  VALUES(p_session_id,p_user_id,p_recipient,p_contact_id,at_start,at_start,at_start+make_interval(mins=>p_minutes))
  RETURNING * INTO STRICT v_share;
  INSERT INTO public.safe_return_events(session_id,user_id,event_type,metadata,created_at)
    VALUES(p_session_id,p_user_id,'live_share_started',terms||jsonb_build_object('shareId',v_share.id),at_start);
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing start receipt'; END IF;
  RETURN QUERY SELECT 'ok'::text,v_share;
END;
$$;
REVOKE ALL ON FUNCTION public.safe_return_start_live_share(uuid,uuid,uuid,integer,uuid,uuid,uuid)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.safe_return_start_live_share(uuid,uuid,uuid,integer,uuid,uuid,uuid) TO service_role;
COMMIT;
