-- A receipt for the start of a Safe Return share.
--
-- When the answer to a start is lost, the phone does not know whether its share is open. It cannot ask again without
-- the risk of a second start, which would end a newer share. With this command the phone gives its request a number.
-- The start and its receipt are stored together, and the same number is answered with the same share or not at all.
-- The trigger of 4451 owns replacement for both callers. This command owns retry receipts.
--
-- Needs 4451. No stored row changes. The server may be deployed before or after: it asks the ledger for exactly this
-- file and offers receipts to the phone only then. Without the command a start with a number is refused and starts
-- nothing. A phone from before goes on as it did.
-- Rollback: db/rollback/2026-12-27-4452-safe-return-share-receipt-rollback.sql, before the one of 4451.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.safe_return_live_shares'::regclass
    AND tgname='start_safe_return_share' AND tgenabled IN ('O','A')
    AND tgfoid=to_regprocedure('public.start_safe_return_share()')) THEN
    RAISE EXCEPTION 'Apply 4451 before 4452';
  END IF;
END
$guard$;

-- The existing start event doubles as the immutable receipt for this session.
CREATE UNIQUE INDEX sre_live_share_start_request
  ON public.safe_return_events(session_id,user_id,(metadata->>'requestId'))
  WHERE event_type='live_share_started' AND metadata ? 'requestId';

CREATE FUNCTION public.safe_return_start_live_share(
  p_session_id uuid, p_user_id uuid, p_contact_id uuid, p_minutes integer,
  p_recipient uuid, p_request_id uuid, p_recover_only boolean
) RETURNS TABLE (outcome text, share public.safe_return_live_shares)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  v_session public.safe_return_sessions;
  v_contact public.safe_return_contacts;
  v_share public.safe_return_live_shares;
  receipt jsonb;
  terms jsonb;
  at_start timestamptz;
BEGIN
  IF p_request_id IS NULL OR p_minutes IS NULL OR p_minutes NOT BETWEEN 5 AND 240 THEN
    RAISE EXCEPTION 'Expected request id and duration in 5..240 minutes' USING ERRCODE='22023';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'A location share needs READ COMMITTED' USING ERRCODE='invalid_transaction_state';
  END IF;
  SELECT * INTO v_session FROM public.safe_return_sessions
   WHERE id=p_session_id AND user_id=p_user_id FOR UPDATE;
  IF NOT FOUND OR v_session.status NOT IN ('pending','active','missed') THEN
    RETURN QUERY SELECT 'session_closed'::text,NULL::public.safe_return_live_shares; RETURN;
  END IF;
  IF v_session.live_share_enabled IS NOT TRUE THEN
    RETURN QUERY SELECT 'not_enabled'::text,NULL::public.safe_return_live_shares; RETURN;
  END IF;
  SELECT * INTO v_contact FROM public.safe_return_contacts
   WHERE id=p_contact_id AND session_id=p_session_id FOR SHARE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'contact_not_found'::text,NULL::public.safe_return_live_shares; RETURN;
  END IF;
  IF v_contact.can_receive_live_location IS NOT TRUE OR v_contact.contact_user_id IS DISTINCT FROM p_recipient THEN
    RETURN QUERY SELECT 'not_permitted'::text,NULL::public.safe_return_live_shares; RETURN;
  END IF;
  PERFORM 1 FROM public.feature_flags WHERE flag='safe_return_enabled' AND enabled FOR SHARE;
  IF NOT FOUND THEN RETURN QUERY SELECT 'not_enabled'::text,NULL::public.safe_return_live_shares; RETURN; END IF;
  PERFORM 1 FROM public.feature_flags WHERE flag='safe_return_live_share_enabled' AND enabled FOR SHARE;
  IF NOT FOUND THEN RETURN QUERY SELECT 'not_enabled'::text,NULL::public.safe_return_live_shares; RETURN; END IF;

  -- This event belongs to the traveler and outlives the contact's account, where no foreign key reaches into JSON.
  -- So the reviewed terms are kept as a digest. The share row names the recipient, and loses them with the account.
  terms := jsonb_build_object('requestId',p_request_id,'durationMinutes',p_minutes,'terms',
    encode(sha256(convert_to(jsonb_build_array(p_request_id,p_contact_id,p_recipient,p_minutes)::text,'UTF8')),'hex'));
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
    IF NOT FOUND OR v_share.expires_at IS NULL OR v_share.expires_at <= clock_timestamp() THEN
      RETURN QUERY SELECT 'ended'::text,NULL::public.safe_return_live_shares; RETURN;
    END IF;
    RETURN QUERY SELECT 'replayed'::text,v_share; RETURN;
  END IF;

  -- A missing receipt after rollback, retention or an interrupted dispatch
  -- cannot turn recovery into a new grant, even with a valid contact.
  IF p_recover_only IS NOT FALSE THEN
    RETURN QUERY SELECT 'receipt_missing'::text,NULL::public.safe_return_live_shares; RETURN;
  END IF;
  -- A retry can never fall through to a legacy insert. A new request needs
  -- the same replacement trigger even after a partial operator rollback.
  LOCK TABLE public.safe_return_live_shares IN ROW EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.safe_return_live_shares'::regclass
    AND tgname='start_safe_return_share' AND tgenabled IN ('O','A')
    AND tgfoid=to_regprocedure('public.start_safe_return_share()')) THEN
    RAISE EXCEPTION 'Safe Return replacement unavailable';
  END IF;
  at_start := clock_timestamp();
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
REVOKE ALL ON FUNCTION public.safe_return_start_live_share(uuid,uuid,uuid,integer,uuid,uuid,boolean)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.safe_return_start_live_share(uuid,uuid,uuid,integer,uuid,uuid,boolean) TO service_role;
DO $post$
DECLARE f regprocedure := 'public.safe_return_start_live_share(uuid,uuid,uuid,integer,uuid,uuid,boolean)';
BEGIN
  IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE')
     OR NOT has_function_privilege('service_role',f,'EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4452): EXECUTE must be held by service_role and by no client';
  END IF;
END $post$;
NOTIFY pgrst,'reload schema';
COMMIT;
