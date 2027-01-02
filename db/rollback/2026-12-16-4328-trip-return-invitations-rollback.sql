BEGIN;
-- 4427 rewrote these functions. Its rollback gives the 4328 texts back. 4329 opens a returned traveler's chat only for
-- the invitation that these functions record. Without them it would keep everybody who comes back out of the chat.
-- 4440 keeps the place of somebody who leaves for the return invitation of this file, the only way back.
DO $order$ BEGIN
 IF to_regprocedure('public.trip_return_unanswered_records()') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4427 before 4328'; END IF;
 IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4440 before 4328'; END IF;
 IF to_regprocedure('public.guard_trip_chat_access()') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4329 before 4328'; END IF;
END $order$;
-- Pause invitations and responses first. Never downgrade with a pending
-- return because older clients cannot enforce its generation. Preserve
-- history and used keys for reapplication.
DO $guard$
BEGIN
  LOCK TABLE public.trip_members IN SHARE ROW EXCLUSIVE MODE NOWAIT;
  IF EXISTS (SELECT FROM public.trip_members m JOIN public.trip_return_invitations r
    ON (r.trip_id,r.traveler_id,r.invited_at)=(m.trip_id,m.user_id,m.created_at)
    WHERE m.role='invited' AND m.status='invited') THEN
    RAISE EXCEPTION '4328: resolve pending return invitations before rollback';
  END IF;
END $guard$;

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
    IF position('public.trip_return_invitations' IN body)=0 THEN
      RAISE EXCEPTION '4328: unexpected state for %',owner;
    END IF;
    FOR part IN SELECT * FROM (VALUES
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$    -- 4328. A prior write cannot stand in for a new invitation.
    IF EXISTS (SELECT FROM public.trip_return_invitations
               WHERE trip_id=v_trip_id AND key_hash=sha256(convert_to(v_key,'UTF8')))
       OR (v_type='INVITE_PARTICIPANT' AND v_payload ? 'departure' AND EXISTS (
           SELECT FROM public.trip_command_receipts WHERE trip_id=v_trip_id AND idempotency_key=v_key)) THEN
      RETURN jsonb_build_object('ok',false,'reason','TRIP_INVITATION_CHANGED','contract_version',2);
    END IF;
    -- 4327. Only trip_invitation_response_once may replay a scoped response.$old$,$new$    -- 4327. Only trip_invitation_response_once may replay a scoped response.$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        IF v_type='INVITE_PARTICIPANT' AND v_payload ? 'departure' THEN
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
        -- enforce_trip_max_members RAISEs P0001 'trip_full' from inside the$old$,$new$        IF FOUND THEN
          RETURN jsonb_build_object('ok', false, 'reason', 'TRIP_PARTICIPANT_ALREADY_EXISTS',
                                    'current_role', v_member.role::text, 'contract_version', 2);
        END IF;
        -- enforce_trip_max_members RAISEs P0001 'trip_full' from inside the$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        END IF; -- 4328 return or first invitation
        v_event_type := CASE v_type WHEN 'INVITE_PARTICIPANT' THEN 'trip.participant_invited' ELSE 'trip.participant_added' END;$old$,$new$        v_event_type := CASE v_type WHEN 'INVITE_PARTICIPANT' THEN 'trip.participant_invited' ELSE 'trip.participant_added' END;$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        IF v_member.status IN ('left','invited') AND EXISTS (SELECT FROM public.trip_return_invitations
            WHERE trip_id=v_trip_id AND traveler_id=v_member.user_id AND invited_at=v_member.created_at) THEN
          RETURN jsonb_build_object('ok',false,'reason','TRIP_INVITATION_CHANGED','contract_version',2);
        END IF;
        v_role := v_member.role::text;
        IF v_role = 'co_host' AND v_actor IS DISTINCT FROM v_trip.owner_id THEN$old$,$new$        v_role := v_member.role::text;
        IF v_role = 'co_host' AND v_actor IS DISTINCT FROM v_trip.owner_id THEN$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        IF (v_member.status='left' OR (v_member.status='invited' AND
            v_payload#>>'{invitation,reviewed}' IS DISTINCT FROM 'true')) AND EXISTS (SELECT FROM public.trip_return_invitations
            WHERE trip_id=v_trip_id AND traveler_id=v_member.user_id AND invited_at=v_member.created_at) THEN
          RETURN jsonb_build_object('ok',false,'reason','TRIP_INVITATION_CHANGED','contract_version',2);
        END IF;
        IF v_payload ? 'invitation' THEN
          IF v_actor IS DISTINCT FROM v_trip.owner_id THEN$old$,$new$        IF v_payload ? 'invitation' THEN
          IF v_actor IS DISTINCT FROM v_trip.owner_id THEN$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        IF NOT public.trip_close_return_invite(v_trip_id,v_subject) THEN
          DELETE FROM public.trip_members WHERE trip_id = v_trip_id AND user_id = v_subject;
        END IF;$old$,$new$        DELETE FROM public.trip_members WHERE trip_id = v_trip_id AND user_id = v_subject;$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        IF NOT public.trip_close_return_invite(v_trip_id,v_actor) THEN
          DELETE FROM public.trip_members WHERE trip_id = v_trip_id AND user_id = v_actor;
        END IF;$old$,$new$        DELETE FROM public.trip_members WHERE trip_id = v_trip_id AND user_id = v_actor;$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        IF v_payload#>>'{invitation,reviewed}' IS DISTINCT FROM 'true' AND EXISTS (SELECT FROM public.trip_return_invitations
            WHERE trip_id=v_trip_id AND traveler_id=v_member.user_id AND invited_at=v_member.created_at) THEN
          RETURN jsonb_build_object('ok',false,'reason','TRIP_INVITATION_CHANGED','contract_version',2);
        END IF;
        v_payload := v_payload - 'invitation';
        -- Route trust and block checks may predate a wait on the trip lock.$old$,$new$        v_payload := v_payload - 'invitation';
        -- Route trust and block checks may predate a wait on the trip lock.$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        IF v_payload#>>'{invitation,reviewed}' IS DISTINCT FROM 'true' AND EXISTS (SELECT FROM public.trip_return_invitations
            WHERE trip_id=v_trip_id AND traveler_id=v_member.user_id AND invited_at=v_member.created_at) THEN
          RETURN jsonb_build_object('ok',false,'reason','TRIP_INVITATION_CHANGED','contract_version',2);
        END IF;
        v_payload := v_payload - 'invitation';
        -- One transaction with the version, outbox, event and command receipt.$old$,$new$        v_payload := v_payload - 'invitation';
        -- One transaction with the version, outbox, event and command receipt.$new$),
      ('public.trip_legacy_invitation_response(uuid,uuid,uuid,text,jsonb)'::regprocedure,$old$  IF p_review->>'reviewed' IS DISTINCT FROM 'true' AND EXISTS (
      SELECT FROM public.trip_return_invitations WHERE trip_id=p_trip AND traveler_id=p_target
        AND invited_at=m.created_at) THEN RETURN conflict; END IF;
  IF p_action='accept' THEN$old$,$new$  IF p_action='accept' THEN$new$),
      ('public.trip_legacy_invitation_response(uuid,uuid,uuid,text,jsonb)'::regprocedure,$old$  ELSIF NOT public.trip_close_return_invite(p_trip,p_target) THEN
    DELETE FROM public.trip_members WHERE trip_id=p_trip AND user_id=p_target;$old$,$new$  ELSE
    DELETE FROM public.trip_members WHERE trip_id=p_trip AND user_id=p_target;$new$),
      ('public.trip_invitation_response_once(jsonb,boolean)'::regprocedure,$old$  IF EXISTS (SELECT FROM public.trip_return_invitations WHERE trip_id=trip AND key_hash=h)
    THEN RETURN conflict; END IF;
  SELECT * INTO prior FROM public.trip_invitation_response_scope WHERE trip_id=trip AND key_hash=h;$old$,$new$  SELECT * INTO prior FROM public.trip_invitation_response_scope WHERE trip_id=trip AND key_hash=h;$new$),
      ('public.trip_invitation_response_once(jsonb,boolean)'::regprocedure,$old$    ELSIF EXISTS (SELECT FROM public.trip_members m WHERE m.trip_id=trip AND m.user_id=target
       AND NOT (m.status='left' AND m.created_at IS NOT DISTINCT FROM prior.invited_at AND EXISTS (
         SELECT FROM public.trip_return_invitations r
         WHERE r.trip_id=trip AND r.traveler_id=target AND r.invited_at=prior.invited_at))) THEN$old$,$new$    ELSIF EXISTS (SELECT FROM public.trip_members WHERE trip_id=trip AND user_id=target) THEN$new$),
      ('public.trip_kernel_execute(jsonb)'::regprocedure,$old$        IF EXISTS (SELECT FROM public.trip_return_invitations
            WHERE trip_id=v_trip_id AND traveler_id=v_member.user_id AND invited_at=v_member.created_at) THEN
          DELETE FROM public.plan_editors WHERE trip_id=v_trip_id AND user_id=v_actor;
        END IF;
        UPDATE public.trip_members SET role = 'member', status = 'accepted'
         WHERE trip_id = v_trip_id AND user_id = v_actor$old$,$new$        UPDATE public.trip_members SET role = 'member', status = 'accepted'
         WHERE trip_id = v_trip_id AND user_id = v_actor$new$),
      ('public.trip_legacy_invitation_response(uuid,uuid,uuid,text,jsonb)'::regprocedure,$old$    IF EXISTS (SELECT FROM public.trip_return_invitations WHERE trip_id=p_trip AND traveler_id=p_target
        AND invited_at=m.created_at) THEN
      DELETE FROM public.plan_editors WHERE trip_id=p_trip AND user_id=p_target;
    END IF;
    UPDATE public.trip_members SET role='member',status='accepted'$old$,$new$    UPDATE public.trip_members SET role='member',status='accepted'$new$)
    ) edits(signature,needle,replacement) WHERE signature=owner LOOP
      IF length(body)-length(replace(body,part.needle,''))<>length(part.needle) THEN
        RAISE EXCEPTION '4328: unexpected % near %',owner,left(part.needle,100);
      END IF;
      body:=replace(body,part.needle,part.replacement);
    END LOOP;
    EXECUTE body;
  END LOOP;
END $patch$;

DROP POLICY trip_keep_inactive_memberships ON public.trip_members;
DROP FUNCTION public.trip_close_return_invite(uuid,uuid);
DROP FUNCTION public.trip_open_return_invite(uuid,uuid,uuid,text,jsonb);
DELETE FROM public.schema_migration_ledger WHERE filename='4328_trip_return_invitations.sql';
COMMIT;
