BEGIN;
-- 4327 checks invitations through this kernel branch.
DO $order$ BEGIN
 IF to_regprocedure('public.trip_invitation_response_once(jsonb,boolean)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4327 before 4325'; END IF;
END $order$;
-- Refuse an in-flight membership writer. Keep writers paused between scripts.
LOCK TABLE public.trip_members IN SHARE ROW EXCLUSIVE MODE NOWAIT;
-- 4325. Drain invitation writers and roll back the app first. Preserve all membership, cooldown and receipt history.
-- Refuse a drifted kernel. Change only the four participant branches and retain grants.
DO $patch$
DECLARE
  body text := pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);
  needle text;
  replacement text;
BEGIN
  IF position('-- 4325. Check the reviewed invitation' IN body) = 0 THEN
    RAISE EXCEPTION '4325: unexpected invitation patch state';
  END IF;
  FOR needle, replacement IN SELECT * FROM (VALUES
    ($old$        -- 4325. Check the reviewed invitation under the same locks as the write.
        IF v_trip.owner_id IS NULL OR v_member.user_id = v_trip.owner_id
           OR v_member.role IS DISTINCT FROM 'invited'
           OR coalesce(v_member.status,'accepted') NOT IN ('invited','accepted')
           OR (v_payload ? 'invitation' AND (
                (v_payload#>>'{invitation,host}') IS DISTINCT FROM v_trip.owner_id::text
                OR (v_payload#>>'{invitation,created_at}')::timestamptz IS DISTINCT FROM v_member.created_at
                OR (v_payload#>>'{invitation,status}') IS DISTINCT FROM v_member.status)) THEN
          RETURN jsonb_build_object('ok',false,'reason','TRIP_AUTH_NOT_INVITED','contract_version',2);
        END IF;
        v_payload := v_payload - 'invitation';
        -- Route trust and block checks may predate a wait on the trip lock.
        IF v_trip.status::text IN ('completed','archived','cancelled')
           OR v_trip.end_date < (clock_timestamp() AT TIME ZONE coalesce(
                (SELECT name FROM pg_catalog.pg_timezone_names WHERE name=v_trip.timezone), 'UTC'))::date
           OR EXISTS (SELECT FROM public.blocks
              WHERE (blocker_id,blocked_id) IN ((v_trip.owner_id,v_actor),(v_actor,v_trip.owner_id)))
           OR EXISTS (SELECT FROM public.trust_restrictions WHERE lifted_at IS NULL
              AND (expires_at IS NULL OR expires_at > clock_timestamp())
              AND ((user_id=v_trip.owner_id AND restriction_type='hosting')
                OR (user_id=v_actor AND restriction_type='private_plan_access'
                    AND coalesce(v_trip.visibility::text,'private') IN ('private','invite')))) THEN
          RETURN jsonb_build_object('ok',false,'reason','TRIP_AUTH_NOT_INVITED','contract_version',2);
        END IF;
        UPDATE public.trip_members SET role = 'member', status = 'accepted'
         WHERE trip_id = v_trip_id AND user_id = v_actor$old$, $new$        UPDATE public.trip_members SET role = 'member'
         WHERE trip_id = v_trip_id AND user_id = v_actor$new$),
    ($old$        -- 4325. Check the reviewed invitation under the same locks as the write.
        IF v_trip.owner_id IS NULL OR v_member.user_id = v_trip.owner_id
           OR v_member.role IS DISTINCT FROM 'invited'
           OR coalesce(v_member.status,'accepted') NOT IN ('invited','accepted')
           OR (v_payload ? 'invitation' AND (
                (v_payload#>>'{invitation,host}') IS DISTINCT FROM v_trip.owner_id::text
                OR (v_payload#>>'{invitation,created_at}')::timestamptz IS DISTINCT FROM v_member.created_at
                OR (v_payload#>>'{invitation,status}') IS DISTINCT FROM v_member.status)) THEN
          RETURN jsonb_build_object('ok',false,'reason','TRIP_AUTH_NOT_INVITED','contract_version',2);
        END IF;
        v_payload := v_payload - 'invitation';
        -- One transaction with the version, outbox, event and command receipt.
        INSERT INTO public.user_interaction_cooldowns AS c(user_id,target_user_id,cooldown_type,expires_at)
        VALUES (v_trip.owner_id,v_actor,'trip_invite',clock_timestamp()+interval '48 hours')
        ON CONFLICT (user_id,target_user_id,cooldown_type) DO UPDATE
          SET expires_at=greatest(c.expires_at,excluded.expires_at);
        DELETE FROM public.trip_members WHERE trip_id = v_trip_id AND user_id = v_actor;
        v_event_type := 'trip.participant_declined';$old$, $new$        DELETE FROM public.trip_members WHERE trip_id = v_trip_id AND user_id = v_actor;
        v_event_type := 'trip.participant_declined';$new$),
    ($old$        IF v_payload ? 'invitation' THEN
          IF v_actor IS DISTINCT FROM v_trip.owner_id THEN
            RETURN jsonb_build_object('ok',false,'reason','TRIP_AUTH_NOT_OWNER','contract_version',2);
          END IF;
          -- 4325. Check the reviewed invitation under the same locks as the write.
          IF v_trip.owner_id IS NULL OR v_member.user_id = v_trip.owner_id
             OR v_member.role IS DISTINCT FROM 'invited'
             OR coalesce(v_member.status,'accepted') NOT IN ('invited','accepted')
             OR (v_payload ? 'invitation' AND (
                  (v_payload#>>'{invitation,host}') IS DISTINCT FROM v_trip.owner_id::text
                  OR (v_payload#>>'{invitation,created_at}')::timestamptz IS DISTINCT FROM v_member.created_at
                  OR (v_payload#>>'{invitation,status}') IS DISTINCT FROM v_member.status)) THEN
            RETURN jsonb_build_object('ok',false,'reason','TRIP_AUTH_NOT_INVITED','contract_version',2);
          END IF;
          v_payload := v_payload - 'invitation';
        END IF;
        DELETE FROM public.trip_members WHERE trip_id = v_trip_id AND user_id = v_subject;
        v_event_type := 'trip.participant_removed';$old$, $new$        DELETE FROM public.trip_members WHERE trip_id = v_trip_id AND user_id = v_subject;
        v_event_type := 'trip.participant_removed';$new$),
    ($old$          IF v_new_role = 'invited' AND (
              v_trip.owner_id IS DISTINCT FROM v_actor OR EXISTS (
                SELECT FROM public.user_interaction_cooldowns WHERE user_id=v_actor
                  AND target_user_id=v_subject AND cooldown_type='trip_invite'
                  AND (expires_at IS NULL OR expires_at>clock_timestamp()))) THEN
            RETURN jsonb_build_object('ok',false,'reason','TRIP_AUTH_NOT_OWNER','contract_version',2);
          END IF;
          IF v_type = 'INVITE_PARTICIPANT' THEN
            -- Legacy row shape, exactly: role 'invited', status left at its default.$old$, $new$          IF v_type = 'INVITE_PARTICIPANT' THEN
            -- Legacy row shape, exactly: role 'invited', status left at its default.$new$)
  ) AS patches(original, revised) LOOP
    IF length(body)-length(replace(body,needle,'')) <> length(needle) THEN
      RAISE EXCEPTION '4325: expected one matching invitation branch, got schema drift';
    END IF;
    body := replace(body,needle,replacement);
  END LOOP;
  EXECUTE body;
END $patch$;
DELETE FROM public.schema_migration_ledger WHERE filename='4325_trip_invitation_responses.sql';
COMMIT;
