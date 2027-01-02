BEGIN;
-- A return invitation is a new generation of the same (trip, traveler).
-- Preserve the departure privately. Never copy prior grants to the new row.
CREATE TABLE IF NOT EXISTS public.trip_return_invitations (
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  traveler_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  invited_at timestamptz NOT NULL,
  host_id uuid NOT NULL,
  key_hash bytea NOT NULL CHECK(octet_length(key_hash)=32),
  departure jsonb NOT NULL CHECK(departure->>'status'='left'),
  PRIMARY KEY(trip_id,traveler_id,invited_at),
  UNIQUE(trip_id,key_hash),
  CHECK(traveler_id<>host_id)
);
ALTER TABLE public.trip_return_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trip_return_invitations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.trip_return_invitations TO service_role;

-- The existing owner DELETE policy must not let a client erase a
-- departure or reviewed invitation and insert an accepted row instead.
CREATE POLICY trip_keep_inactive_memberships ON public.trip_members
  AS RESTRICTIVE FOR DELETE TO anon,authenticated USING (status='accepted');

-- Both paths use the same lock order and conditional transition. Only the
-- kernel publishes the event, version, receipt and outbox entry.
CREATE FUNCTION public.trip_open_return_invite(
  p_trip uuid,p_host uuid,p_guest uuid,p_key text,p_previous jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  t public.trips%ROWTYPE;
  m public.trip_members%ROWTYPE;
  stamp timestamptz;
  h bytea:=sha256(convert_to(p_key,'UTF8'));
BEGIN
  IF p_host IS NULL OR p_guest IS NULL OR p_host=p_guest OR p_key IS NULL
     OR char_length(p_key) NOT BETWEEN 1 AND 200 THEN RETURN false; END IF;
  SELECT * INTO t FROM public.trips WHERE id=p_trip FOR UPDATE;
  IF NOT FOUND OR t.owner_id IS DISTINCT FROM p_host THEN RETURN false; END IF;
  SELECT * INTO m FROM public.trip_members WHERE trip_id=p_trip AND user_id=p_guest FOR UPDATE;
  IF NOT FOUND OR m.status IS DISTINCT FROM 'left'
     OR m.role::text NOT IN ('member','viewer','co_host') OR m.permissions->>'access'='retained_record_only'
     OR m.role::text IS DISTINCT FROM (p_previous->>'role')
     OR m.created_at IS DISTINCT FROM (p_previous->>'created_at')::timestamptz
     OR m.permissions_version IS DISTINCT FROM (p_previous->>'permissions_version')::integer
     OR t.status::text IN ('completed','archived','cancelled')
     OR t.end_date < (clock_timestamp() AT TIME ZONE coalesce(
          (SELECT name FROM pg_catalog.pg_timezone_names WHERE name=t.timezone),'UTC'))::date
     OR EXISTS (SELECT FROM public.blocks WHERE (blocker_id,blocked_id) IN ((p_host,p_guest),(p_guest,p_host)))
     OR EXISTS (SELECT FROM public.trust_restrictions WHERE user_id=p_host AND restriction_type='hosting'
          AND lifted_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp()))
     OR EXISTS (SELECT FROM public.user_interaction_cooldowns WHERE user_id=p_host AND target_user_id=p_guest
          AND cooldown_type='trip_invite' AND (expires_at IS NULL OR expires_at>clock_timestamp()))
     OR EXISTS (SELECT FROM public.trip_command_receipts WHERE trip_id=p_trip AND idempotency_key=p_key)
     OR EXISTS (SELECT FROM public.trip_invitation_response_scope WHERE trip_id=p_trip AND key_hash=h)
     OR EXISTS (SELECT FROM public.trip_return_invitations WHERE trip_id=p_trip AND key_hash=h)
  THEN RETURN false; END IF;

  stamp:=greatest(clock_timestamp(),m.created_at+interval '1 microsecond');
  INSERT INTO public.trip_return_invitations(trip_id,traveler_id,invited_at,host_id,key_hash,departure)
    VALUES(p_trip,p_guest,stamp,p_host,h,jsonb_build_object('status',m.status,'role',m.role,
      'created_at',m.created_at,'joined_at',m.joined_at,'updated_at',m.updated_at,
      'permissions',m.permissions,'permissions_version',m.permissions_version,'invite_link_id',m.invite_link_id,
      'plan_editor',EXISTS (SELECT FROM public.plan_editors WHERE trip_id=p_trip AND user_id=p_guest)));
  DELETE FROM public.plan_editors WHERE trip_id=p_trip AND user_id=p_guest;
  UPDATE public.trip_members SET status='invited',role='invited',created_at=stamp,
    permissions=NULL,permissions_version=permissions_version+1,joined_at=NULL,invite_link_id=NULL,updated_at=stamp
    WHERE trip_id=p_trip AND user_id=p_guest;
  IF NOT FOUND THEN RAISE EXCEPTION 'Return invitation was not saved'; END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.trip_open_return_invite(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_open_return_invite(uuid,uuid,uuid,text,jsonb) TO service_role;

-- Keep a dormant membership after a decline/cancel. Its timestamp identifies
-- the closed generation for exact retries. Never restore co-host privileges.
CREATE FUNCTION public.trip_close_return_invite(p_trip uuid,p_guest uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.trip_members m SET status='left',role='member',updated_at=clock_timestamp(),
    permissions=NULL,permissions_version=permissions_version+1,joined_at=NULL,invite_link_id=NULL
    WHERE m.trip_id=p_trip AND m.user_id=p_guest AND m.role='invited' AND m.status='invited'
      AND EXISTS (SELECT FROM public.trip_return_invitations r
        WHERE r.trip_id=p_trip AND r.traveler_id=p_guest AND r.invited_at=m.created_at);
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.trip_close_return_invite(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_close_return_invite(uuid,uuid) TO service_role;

-- Check each anchor before changing any installed owner. Unexpected versions
-- abort the transaction. Leave unrelated kernel changes in place.
DO $patch$
DECLARE
  owner regprocedure;
  body text;
  part record;
BEGIN
  FOR owner IN SELECT DISTINCT signature::regprocedure FROM (VALUES
    ('public.trip_kernel_execute(jsonb)'),
    ('public.trip_legacy_invitation_response(uuid,uuid,uuid,text,jsonb)'),
    ('public.trip_invitation_response_once(jsonb,boolean)')
  ) f(signature) LOOP
    body:=pg_get_functiondef(owner);
    IF position('public.trip_return_invitations' IN body)>0 THEN
      RAISE EXCEPTION '4328: unexpected state for %',owner;
    END IF;
    FOR part IN SELECT * FROM (VALUES
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$    -- 4327. Only trip_invitation_response_once may replay a scoped response.$old$,$new$    -- 4328. A prior write cannot stand in for a new invitation.
    IF EXISTS (SELECT FROM public.trip_return_invitations
               WHERE trip_id=v_trip_id AND key_hash=sha256(convert_to(v_key,'UTF8')))
       OR (v_type='INVITE_PARTICIPANT' AND v_payload ? 'departure' AND EXISTS (
           SELECT FROM public.trip_command_receipts WHERE trip_id=v_trip_id AND idempotency_key=v_key)) THEN
      RETURN jsonb_build_object('ok',false,'reason','TRIP_INVITATION_CHANGED','contract_version',2);
    END IF;
    -- 4327. Only trip_invitation_response_once may replay a scoped response.$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        IF FOUND THEN
          RETURN jsonb_build_object('ok', false, 'reason', 'TRIP_PARTICIPANT_ALREADY_EXISTS',
                                    'current_role', v_member.role::text, 'contract_version', 2);
        END IF;
        -- enforce_trip_max_members RAISEs P0001 'trip_full' from inside the$old$,$new$        IF v_type='INVITE_PARTICIPANT' AND v_payload ? 'departure' THEN
          IF NOT public.trip_open_return_invite(v_trip_id,v_actor,v_subject,v_key,v_payload->'departure') THEN
            RETURN jsonb_build_object('ok',false,'reason','TRIP_INVITATION_CHANGED','contract_version',2);
          END IF;
          v_payload:=v_payload-'departure';
          SELECT * INTO STRICT v_member FROM public.trip_members WHERE trip_id=v_trip_id AND user_id=v_subject;
        ELSE
        IF FOUND THEN
          RETURN jsonb_build_object('ok', false, 'reason', 'TRIP_PARTICIPANT_ALREADY_EXISTS',
                                    'current_role', v_member.role::text, 'contract_version', 2);
        END IF;
        -- enforce_trip_max_members RAISEs P0001 'trip_full' from inside the$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        v_event_type := CASE v_type WHEN 'INVITE_PARTICIPANT' THEN 'trip.participant_invited' ELSE 'trip.participant_added' END;$old$,$new$        END IF; -- 4328 return or first invitation
        v_event_type := CASE v_type WHEN 'INVITE_PARTICIPANT' THEN 'trip.participant_invited' ELSE 'trip.participant_added' END;$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        v_role := v_member.role::text;
        IF v_role = 'co_host' AND v_actor IS DISTINCT FROM v_trip.owner_id THEN$old$,$new$        IF v_member.status IN ('left','invited') AND EXISTS (SELECT FROM public.trip_return_invitations
            WHERE trip_id=v_trip_id AND traveler_id=v_member.user_id AND invited_at=v_member.created_at) THEN
          RETURN jsonb_build_object('ok',false,'reason','TRIP_INVITATION_CHANGED','contract_version',2);
        END IF;
        v_role := v_member.role::text;
        IF v_role = 'co_host' AND v_actor IS DISTINCT FROM v_trip.owner_id THEN$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        IF v_payload ? 'invitation' THEN
          IF v_actor IS DISTINCT FROM v_trip.owner_id THEN$old$,$new$        IF (v_member.status='left' OR (v_member.status='invited' AND
            v_payload#>>'{invitation,reviewed}' IS DISTINCT FROM 'true')) AND EXISTS (SELECT FROM public.trip_return_invitations
            WHERE trip_id=v_trip_id AND traveler_id=v_member.user_id AND invited_at=v_member.created_at) THEN
          RETURN jsonb_build_object('ok',false,'reason','TRIP_INVITATION_CHANGED','contract_version',2);
        END IF;
        IF v_payload ? 'invitation' THEN
          IF v_actor IS DISTINCT FROM v_trip.owner_id THEN$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        DELETE FROM public.trip_members WHERE trip_id = v_trip_id AND user_id = v_subject;$old$,$new$        IF NOT public.trip_close_return_invite(v_trip_id,v_subject) THEN
          DELETE FROM public.trip_members WHERE trip_id = v_trip_id AND user_id = v_subject;
        END IF;$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        DELETE FROM public.trip_members WHERE trip_id = v_trip_id AND user_id = v_actor;$old$,$new$        IF NOT public.trip_close_return_invite(v_trip_id,v_actor) THEN
          DELETE FROM public.trip_members WHERE trip_id = v_trip_id AND user_id = v_actor;
        END IF;$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        v_payload := v_payload - 'invitation';
        -- Route trust and block checks may predate a wait on the trip lock.$old$,$new$        IF v_payload#>>'{invitation,reviewed}' IS DISTINCT FROM 'true' AND EXISTS (SELECT FROM public.trip_return_invitations
            WHERE trip_id=v_trip_id AND traveler_id=v_member.user_id AND invited_at=v_member.created_at) THEN
          RETURN jsonb_build_object('ok',false,'reason','TRIP_INVITATION_CHANGED','contract_version',2);
        END IF;
        v_payload := v_payload - 'invitation';
        -- Route trust and block checks may predate a wait on the trip lock.$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        v_payload := v_payload - 'invitation';
        -- One transaction with the version, outbox, event and command receipt.$old$,$new$        IF v_payload#>>'{invitation,reviewed}' IS DISTINCT FROM 'true' AND EXISTS (SELECT FROM public.trip_return_invitations
            WHERE trip_id=v_trip_id AND traveler_id=v_member.user_id AND invited_at=v_member.created_at) THEN
          RETURN jsonb_build_object('ok',false,'reason','TRIP_INVITATION_CHANGED','contract_version',2);
        END IF;
        v_payload := v_payload - 'invitation';
        -- One transaction with the version, outbox, event and command receipt.$new$),
      ('public.trip_legacy_invitation_response(uuid,uuid,uuid,text,jsonb)'::regprocedure,$old$  IF p_action='accept' THEN$old$,$new$  IF p_review->>'reviewed' IS DISTINCT FROM 'true' AND EXISTS (
      SELECT FROM public.trip_return_invitations WHERE trip_id=p_trip AND traveler_id=p_target
        AND invited_at=m.created_at) THEN RETURN conflict; END IF;
  IF p_action='accept' THEN$new$),
      ('public.trip_legacy_invitation_response(uuid,uuid,uuid,text,jsonb)'::regprocedure,$old$  ELSE
    DELETE FROM public.trip_members WHERE trip_id=p_trip AND user_id=p_target;$old$,$new$  ELSIF NOT public.trip_close_return_invite(p_trip,p_target) THEN
    DELETE FROM public.trip_members WHERE trip_id=p_trip AND user_id=p_target;$new$),
      ('public.trip_invitation_response_once(jsonb,boolean)'::regprocedure,$old$  SELECT * INTO prior FROM public.trip_invitation_response_scope WHERE trip_id=trip AND key_hash=h;$old$,$new$  IF EXISTS (SELECT FROM public.trip_return_invitations WHERE trip_id=trip AND key_hash=h)
    THEN RETURN conflict; END IF;
  SELECT * INTO prior FROM public.trip_invitation_response_scope WHERE trip_id=trip AND key_hash=h;$new$),
      ('public.trip_invitation_response_once(jsonb,boolean)'::regprocedure,$old$    ELSIF EXISTS (SELECT FROM public.trip_members WHERE trip_id=trip AND user_id=target) THEN$old$,$new$    ELSIF EXISTS (SELECT FROM public.trip_members m WHERE m.trip_id=trip AND m.user_id=target
       AND NOT (m.status='left' AND m.created_at IS NOT DISTINCT FROM prior.invited_at AND EXISTS (
         SELECT FROM public.trip_return_invitations r
         WHERE r.trip_id=trip AND r.traveler_id=target AND r.invited_at=prior.invited_at))) THEN$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        UPDATE public.trip_members SET role = 'member', status = 'accepted'
         WHERE trip_id = v_trip_id AND user_id = v_actor$old$,$new$        IF EXISTS (SELECT FROM public.trip_return_invitations
            WHERE trip_id=v_trip_id AND traveler_id=v_member.user_id AND invited_at=v_member.created_at) THEN
          DELETE FROM public.plan_editors WHERE trip_id=v_trip_id AND user_id=v_actor;
        END IF;
        UPDATE public.trip_members SET role = 'member', status = 'accepted'
         WHERE trip_id = v_trip_id AND user_id = v_actor$new$),
      ('public.trip_legacy_invitation_response(uuid,uuid,uuid,text,jsonb)'::regprocedure,$old$    UPDATE public.trip_members SET role='member',status='accepted'$old$,$new$    IF EXISTS (SELECT FROM public.trip_return_invitations WHERE trip_id=p_trip AND traveler_id=p_target
        AND invited_at=m.created_at) THEN
      DELETE FROM public.plan_editors WHERE trip_id=p_trip AND user_id=p_target;
    END IF;
    UPDATE public.trip_members SET role='member',status='accepted'$new$)
    ) edits(signature,needle,replacement) WHERE signature=owner LOOP
      IF length(body)-length(replace(body,part.needle,''))<>length(part.needle) THEN
        RAISE EXCEPTION '4328: unexpected % near %',owner,left(part.needle,100);
      END IF;
      body:=replace(body,part.needle,part.replacement);
    END LOOP;
    EXECUTE body;
  END LOOP;
END $patch$;
COMMIT;
