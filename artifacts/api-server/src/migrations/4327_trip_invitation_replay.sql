BEGIN;
-- An invitation can disappear on success and the same user can later be
-- invited again. Keep only its binding here. The kernel receipt remains
-- authoritative for the event and version. Legacy has neither.
-- A rollback retains this table so old keys cannot become new writes.
CREATE TABLE IF NOT EXISTS public.trip_invitation_response_scope (
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  key_hash bytea NOT NULL CHECK(octet_length(key_hash)=32),
  host_id uuid NOT NULL,
  traveler_id uuid NOT NULL,
  response text NOT NULL CHECK(response IN ('ACCEPT_INVITE','DECLINE_INVITE','REMOVE_PARTICIPANT')),
  revision text NOT NULL CHECK(revision ~ '^[a-f0-9]{64}$'),
  invited_at timestamptz,
  kernel boolean NOT NULL,
  PRIMARY KEY(trip_id,key_hash),
  CHECK(host_id<>traveler_id)
);
ALTER TABLE public.trip_invitation_response_scope ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trip_invitation_response_scope FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.trip_invitation_response_scope TO service_role;

-- The key space is shared with other trip commands. Prevent an ordinary
-- member removal (or unrelated command) from consuming an invitation replay.
DO $patch$
DECLARE
  body text:=pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);
  needle text:='    -- Idempotency (§22.4): same key => same answer, no second transition.';
  guard text:=$guard$    -- 4327. Only trip_invitation_response_once may replay a scoped response.
    IF EXISTS (SELECT FROM public.trip_invitation_response_scope
                WHERE trip_id=v_trip_id AND key_hash=sha256(convert_to(v_key,'UTF8'))) THEN
      RETURN jsonb_build_object('ok',false,'reason','TRIP_AUTH_IDEMPOTENCY_KEY_FOREIGN','contract_version',2);
    END IF;
$guard$;
BEGIN
  IF position('-- 4327.' IN body)>0 OR position('-- 4325.' IN body)=0
     OR length(body)-length(replace(body,needle,''))<>length(needle) THEN
    RAISE EXCEPTION '4327: unexpected kernel state';
  END IF;
  EXECUTE replace(body,needle,guard||needle);
END $patch$;

-- p_kernel NULL is a receipt lookup only, after the route has observed a
-- consumed invitation. TRUE and FALSE delegate to the current write owners.
CREATE FUNCTION public.trip_invitation_response_once(p_command jsonb,p_kernel boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  trip uuid:=(p_command->>'trip_id')::uuid;
  actor uuid:=(p_command->>'actor_user_id')::uuid;
  kind text:=p_command->>'type';
  action text:=CASE kind WHEN 'ACCEPT_INVITE' THEN 'accept' WHEN 'DECLINE_INVITE' THEN 'decline'
    WHEN 'REMOVE_PARTICIPANT' THEN 'cancel' END;
  target uuid:=CASE WHEN action='cancel' THEN (p_command#>>'{payload,user_id}')::uuid ELSE actor END;
  review jsonb:=p_command#>'{payload,invitation}';
  token text:=review->>'revision';
  k text:=p_command->>'idempotency_key';
  h bytea:=sha256(convert_to(k,'UTF8'));
  host uuid;
  prior public.trip_invitation_response_scope%ROWTYPE;
  receipt public.trip_command_receipts%ROWTYPE;
  answer jsonb;
  conflict CONSTANT jsonb:='{"ok":false,"reason":"TRIP_INVITATION_CHANGED","contract_version":2}';
BEGIN
  IF action IS NULL OR trip IS NULL OR actor IS NULL OR target IS NULL OR k IS NULL
     OR char_length(k) NOT BETWEEN 1 AND 200 OR p_command->>'actor_role' IS DISTINCT FROM 'user' THEN
    RETURN conflict;
  END IF;
  SELECT owner_id INTO host FROM public.trips WHERE id=trip FOR UPDATE;
  IF host IS NULL OR host=target OR (action='cancel' AND actor<>host) THEN RETURN conflict; END IF;

  SELECT * INTO prior FROM public.trip_invitation_response_scope WHERE trip_id=trip AND key_hash=h;
  IF FOUND THEN
    IF prior.host_id<>host OR prior.traveler_id<>target OR prior.response<>kind
       OR (token IS NOT NULL AND token<>prior.revision) THEN RETURN conflict; END IF;
    -- Never project an old receipt over a replacement, departure or removal.
    IF action='accept' THEN
      PERFORM FROM public.trip_members WHERE trip_id=trip AND user_id=target
        AND role='member' AND status='accepted' AND created_at IS NOT DISTINCT FROM prior.invited_at FOR UPDATE;
      IF NOT FOUND THEN RETURN conflict; END IF;
    ELSIF EXISTS (SELECT FROM public.trip_members WHERE trip_id=trip AND user_id=target) THEN
      RETURN conflict;
    END IF;
    IF prior.kernel THEN
      SELECT * INTO receipt FROM public.trip_command_receipts WHERE trip_id=trip AND idempotency_key=k
        AND actor_user_id=actor AND actor_role='user' AND command_type=kind
        AND result_json->>'user_id'=target::text AND (action<>'cancel' OR result_json->>'role'='invited');
      IF NOT FOUND THEN RETURN conflict; END IF;
    END IF;
    RETURN jsonb_build_object('ok',true,'duplicate',true,'trip_id',trip,'user_id',target,'action',action,
      'event_id',receipt.event_id,'version',receipt.result_version,'contract_version',2);
  END IF;

  -- An old or unrelated command is not proof of this response.
  IF EXISTS (SELECT FROM public.trip_command_receipts WHERE trip_id=trip AND idempotency_key=k) THEN
    RETURN conflict;
  END IF;
  IF p_kernel IS NULL THEN RETURN '{"ok":false,"reason":"missing"}'::jsonb; END IF;
  IF token IS NULL OR token !~ '^[a-f0-9]{64}$' OR review->>'host' IS DISTINCT FROM host::text
     OR NOT (review ?& ARRAY['status','created_at']) THEN RETURN conflict; END IF;
  IF p_kernel THEN
    answer:=public.trip_kernel_execute(p_command);
  ELSE
    answer:=public.trip_legacy_invitation_response(trip,actor,target,action,review);
  END IF;
  IF answer->>'ok' IS DISTINCT FROM 'true' THEN RETURN answer; END IF;
  INSERT INTO public.trip_invitation_response_scope(trip_id,key_hash,host_id,traveler_id,response,revision,invited_at,kernel)
    VALUES(trip,h,host,target,kind,token,(review->>'created_at')::timestamptz,p_kernel);
  RETURN answer;
END;
$$;
REVOKE ALL ON FUNCTION public.trip_invitation_response_once(jsonb,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_invitation_response_once(jsonb,boolean) TO service_role;
COMMIT;
