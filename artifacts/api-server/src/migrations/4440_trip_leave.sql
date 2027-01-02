-- A traveler leaves a trip (D18-2). Installing this file is what makes it possible: there is no other switch. Without it
-- GET /api/trips/:tripId/leave says that leaving is not possible, the app shows no button, and nothing changes.
--
-- A traveler ends their own place on a trip. The row stays, with its role, permissions and plan editor entry: 4328
-- records them when the organizer invites the person again. Triggers withdraw the rest in the same transaction: the
-- trip chat (3763, 4329), Roam consent (4343), Trail and group reviews (4269, 4267), opportunities (4319), private
-- places (3972) and the plan audience (3727). Payments are not touched.
--
-- The person's invitations to the trip's open meetups are deleted, with their votes on the times. Not declined: that
-- would be an answer they did not give, and after a return the organizer can invite them again. Meetups they created
-- stay. Their id leaves the live positions other people share with chosen members, so a return does not reopen one.
--
-- trail_fare_over (4395) asks only for the payer's role, which was enough while a place always ended by deleting the
-- row. It now asks for an accepted place, so a payment of somebody who left stands as one of somebody removed does.
--
-- The server that filters on the accepted status (commit 1d72c0f8c or later) must be running before this is installed,
-- and no older one may run while a 'left' row exists: db/rollback/2026-12-27-4440-return-to-previous-server.sql.
-- 4399 must be installed: the older policy on trips asks only for the role and would show a private trip to somebody who left.
-- Undo this before 4395, 4343, 4329 or 4328 is undone. Each of their rollbacks refuses while this is installed.
-- Rollback: db/rollback/2026-12-27-4440-trip-leave-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $pre$
DECLARE missing text;
BEGIN
  IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'trip_apply_departure is already installed';
  END IF;
  -- The function body names these only when it runs, so each is asked for here.
  SELECT string_agg(need.part||' ('||need.migration||')',', ' ORDER BY need.migration,need.part) INTO missing FROM (VALUES
    ('trip_crew_location_sessions.stopped_at','baseline'),('trip_crew_location_sessions.status','baseline'),
    ('trip_crew_location_sessions.allowed_member_ids','baseline'),('trip_members.joined_at','baseline'),
    ('meetups.trip_id','baseline'),('meetups.status','baseline'),('meetups.starts_at','baseline'),('meetups.ends_at','baseline'),('meetups.approximate_date','baseline'),
    ('meetup_invites.meetup_id','baseline'),('meetup_invites.user_id','baseline'),('meetup_time_options.meetup_id','baseline'),
    ('meetup_time_votes.option_id','baseline'),('meetup_time_votes.user_id','baseline'),
    ('trip_presence.user_id','2763'),('trip_plan_participants.attendance_state','2771'),('trip_plan_items.status','0010'),
    ('trip_subgroups.trip_id','2780'),('trip_subgroup_members.left_at','2780'),
    ('trip_meeting_checkpoints.status','2794'),('trip_meeting_checkpoint_participants.arrival_state','2794'),
    ('trip_organizer_offers.successor','4291'),('trip_return_invitations.departure','4328'),
    ('message_thread_members.trip_access_ended_at','4329')) need(part,migration)
  WHERE NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.'||split_part(need.part,'.',1))
    AND attname=split_part(need.part,'.',2) AND NOT attisdropped);
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'Install these first: %',missing; END IF;
  SELECT string_agg(need.trigger||' ('||need.migration||')',', ' ORDER BY need.migration) INTO missing FROM (VALUES
    ('trip_members_clear_plan_audience','3727'),('trip_members_end_thread_membership','3763'),
    ('trip_members_clear_anchor_grants','3972'),('retire_member_group_reviews','4267'),('retire_member_trail_reviews','4269'),
    ('revoke_trip_opportunity_access','4319'),('resume_trip_chat_after_acceptance','4329'),('roam_revoke_member','4343')
  ) need(trigger,migration)
  WHERE NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.trip_members'::regclass AND tgname=need.trigger
    AND NOT tgisinternal AND tgenabled<>'D');
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'A departure needs these triggers on trip_members: %',missing; END IF;
  IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid='public.trips'::regclass AND polname='trips_client_scope' AND NOT polpermissive) THEN
    RAISE EXCEPTION 'Install 4399 first: without it somebody who left still reads a private trip'; END IF;
END
$pre$;

CREATE FUNCTION public.trip_apply_departure(p_trip uuid,p_person uuid,p_joined timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  t public.trips%ROWTYPE;
  m public.trip_members%ROWTYPE;
  stamp timestamptz;
  zone text;
  meetups_over timestamptz; earliest timestamp;
BEGIN
  -- The order of every membership write: trip, then member.
  SELECT * INTO t FROM public.trips WHERE id=p_trip FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','TRIP_NOT_FOUND'); END IF;
  SELECT * INTO m FROM public.trip_members WHERE trip_id=p_trip AND user_id=p_person FOR UPDATE;
  IF t.owner_id=p_person OR (FOUND AND m.role::text='owner') THEN
    RETURN jsonb_build_object('ok',false,'reason','TRIP_PARTICIPANT_IS_OWNER'); END IF;
  IF m.user_id IS NULL OR m.role::text NOT IN ('member','co_host','viewer') OR m.status NOT IN ('accepted','left') THEN
    RETURN jsonb_build_object('ok',false,'reason','TRIP_PARTICIPANT_NOT_FOUND'); END IF;
  -- A later membership, or a record kept only for history, is not the place this request is about.
  IF m.created_at IS DISTINCT FROM p_joined OR coalesce(m.permissions->>'access','')='retained_record_only' THEN
    RETURN jsonb_build_object('ok',false,'reason','TRIP_PARTICIPANT_CHANGED'); END IF;
  IF m.status='left' THEN
    RETURN jsonb_build_object('ok',true,'duplicate',true,'role',m.role,'status','left'); END IF;
  -- The same end rule as trip_open_return_invite (4328).
  zone:=coalesce((SELECT name FROM pg_catalog.pg_timezone_names WHERE name=t.timezone),'UTC');
  IF t.status::text IN ('completed','archived','cancelled')
     OR t.end_date < (clock_timestamp() AT TIME ZONE zone)::date THEN
    RETURN jsonb_build_object('ok',false,'reason','TRIP_LIFECYCLE_ENDED'); END IF;

  stamp:=clock_timestamp();
  -- joined_at is never empty after a departure. That tells it from a return invitation that was declined, which 4328
  -- also keeps as 'left', with the time of the invitation as created_at: nobody departed then.
  UPDATE public.trip_members SET status='left',permissions_version=permissions_version+1,updated_at=stamp,
    joined_at=coalesce(joined_at,created_at)
    WHERE trip_id=p_trip AND user_id=p_person;
  IF NOT FOUND THEN RAISE EXCEPTION 'Departure was not saved'; END IF;

  -- What the crew sees of the person ends with the place.
  UPDATE public.trip_crew_location_sessions SET status='stopped',stopped_at=stamp
    WHERE trip_id=p_trip AND user_id=p_person AND status='active';
  UPDATE public.trip_crew_location_sessions SET allowed_member_ids=array_remove(allowed_member_ids,p_person)
    WHERE trip_id=p_trip AND status='active' AND p_person=ANY(allowed_member_ids);
  DELETE FROM public.trip_presence WHERE trip_id=p_trip AND user_id=p_person;
  UPDATE public.trip_subgroup_members s SET left_at=stamp FROM public.trip_subgroups g
    WHERE g.id=s.subgroup_id AND g.trip_id=p_trip AND s.user_id=p_person AND s.left_at IS NULL;
  -- The rule of LEAVE_PLAN (2772). Plans already done keep who was there.
  DELETE FROM public.trip_plan_participants a USING public.trip_plan_items i
    WHERE i.id=a.plan_id AND i.trip_id=p_trip AND a.user_id=p_person AND a.attendance_state='interested'
      AND i.status IS DISTINCT FROM 'done';
  UPDATE public.trip_plan_participants a SET attendance_state='left',updated_at=stamp FROM public.trip_plan_items i
    WHERE i.id=a.plan_id AND i.trip_id=p_trip AND a.user_id=p_person AND a.attendance_state IN ('going','maybe')
      AND i.status IS DISTINCT FROM 'done';
  -- Nobody waits at an open meeting point for someone who left.
  DELETE FROM public.trip_meeting_checkpoint_participants a USING public.trip_meeting_checkpoints c
    WHERE c.id=a.checkpoint_id AND c.trip_id=p_trip AND c.status='open' AND a.user_id=p_person
      AND a.arrival_state IN ('pending','en_route','late');
  -- A confirmed time is stored as the local hour marked UTC (routes/meetups.ts), others as the real moment. Over: when both
  -- readings say so, or the day without an hour has passed; for a trip without a known zone, when it has everywhere on earth.
  earliest:=CASE WHEN zone=t.timezone THEN stamp AT TIME ZONE zone ELSE (stamp AT TIME ZONE 'UTC')-interval '12 hours' END; meetups_over:=least(stamp,earliest AT TIME ZONE 'UTC');
  DELETE FROM public.meetup_time_votes v USING public.meetup_time_options o,public.meetups e
    WHERE o.id=v.option_id AND e.id=o.meetup_id AND e.trip_id=p_trip AND v.user_id=p_person AND e.status<>'cancelled'
      AND coalesce(coalesce(e.ends_at,e.starts_at)>=meetups_over,e.approximate_date>=earliest::date,true);
  DELETE FROM public.meetup_invites a USING public.meetups e
    WHERE e.id=a.meetup_id AND e.trip_id=p_trip AND a.user_id=p_person AND e.status<>'cancelled'
      AND coalesce(coalesce(e.ends_at,e.starts_at)>=meetups_over,e.approximate_date>=earliest::date,true);
  DELETE FROM public.trip_organizer_offers WHERE trip=p_trip AND successor=p_person;

  RETURN jsonb_build_object('ok',true,'duplicate',false,'role',m.role,'status','left');
END;
$$;
REVOKE ALL ON FUNCTION public.trip_apply_departure(uuid,uuid,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_apply_departure(uuid,uuid,timestamptz) TO service_role;

DO $patch$
DECLARE body text:=pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure); part record;
  seat constant text:=$f$m.role::text IN ('owner','member')$f$;
  arm constant text:=$f$WHEN t IN ('trip.participant_removed','trip.participant_declined') THEN$f$;
BEGIN
  IF position('LEAVE_TRIP' IN body)>0 THEN RAISE EXCEPTION 'The Trips kernel already knows LEAVE_TRIP'; END IF;
  FOR part IN SELECT * FROM (VALUES
    ($old$WHEN 'DECLINE_INVITE' THEN 'invited'$old$,
     $new$WHEN 'DECLINE_INVITE' THEN 'invited' WHEN 'LEAVE_TRIP' THEN 'crew'$new$),
    ($old$      WHEN 'ACCEPT_INVITE' THEN
        -- v_member is the actor's own 'invited' row, locked by the capability check.$old$,
     $new$      WHEN 'LEAVE_TRIP' THEN
        -- The traveler ends their own place. The payload names the membership the server read.
        v_family := 'participant';
        IF jsonb_typeof(v_payload->'created_at') IS DISTINCT FROM 'string' OR (v_payload - 'created_at') <> '{}'::jsonb THEN
          RETURN jsonb_build_object('ok',false,'reason','TRIP_COMMAND_MALFORMED','detail','created_at required','contract_version',2);
        END IF;
        v_result := public.trip_apply_departure(v_trip_id,v_actor,(v_payload->>'created_at')::timestamptz);
        IF v_result->>'ok' IS DISTINCT FROM 'true' OR v_result->>'duplicate' IS DISTINCT FROM 'false' THEN
          RETURN jsonb_build_object('ok',false,'reason',coalesce(v_result->>'reason','TRIP_AUTH_NOT_CREW'),'contract_version',2);
        END IF;
        v_payload := jsonb_build_object('role_at_departure',v_result->>'role');
        v_result := jsonb_build_object('trip_id',v_trip_id,'user_id',v_actor,'role',v_result->>'role','status','left');
        v_event_type := 'trip.participant_left';

      WHEN 'ACCEPT_INVITE' THEN
        -- v_member is the actor's own 'invited' row, locked by the capability check.$new$),
    ($old$        v_role := v_member.role::text;
        IF v_role = 'co_host' AND v_actor IS DISTINCT FROM v_trip.owner_id THEN$old$,
     $new$        IF v_member.status = 'left' THEN -- leave trip: a role is given to somebody who is on it
          RETURN jsonb_build_object('ok', false, 'reason', 'TRIP_PARTICIPANT_NOT_FOUND', 'contract_version', 2);
        END IF;
        v_role := v_member.role::text;
        IF v_role = 'co_host' AND v_actor IS DISTINCT FROM v_trip.owner_id THEN$new$)
  ) edits(needle,replacement) LOOP
    IF length(body)-length(replace(body,part.needle,''))<>length(part.needle) THEN
      RAISE EXCEPTION 'Unexpected Trips kernel near %',left(part.needle,80); END IF;
    body:=replace(body,part.needle,part.replacement);
  END LOOP;
  EXECUTE body;

  body:=pg_get_functiondef('public.trail_fare_over(uuid)'::regprocedure);
  IF length(body)-length(replace(body,seat,''))<>length(seat) THEN RAISE EXCEPTION 'Unexpected trail_fare_over'; END IF;
  EXECUTE replace(body,seat,seat||$f$ AND m.status = 'accepted'$f$);

  -- The snapshot fold takes the event as trip_apply_departure writes it: off the crew, off the plans that are not done.
  -- The rollback keeps this, because the events stay in the ledger. A removal leaves plan attendance as it is, in the
  -- table and in the fold.
  body:=pg_get_functiondef('public.trip_snapshot_fold(jsonb,jsonb)'::regprocedure);
  IF position('''trip.participant_left''' IN body)=0 THEN
    IF length(body)-length(replace(body,arm,''))<>length(arm) THEN
      RAISE EXCEPTION 'Unexpected trip_snapshot_fold'; END IF;
    EXECUTE replace(body,arm,
      $f$WHEN t = 'trip.participant_left' THEN
      s := jsonb_set(s, '{crew_summary}', (s->'crew_summary') - (res->>'user_id'));
      s := jsonb_set(s, '{attendance}', coalesce((
             SELECT jsonb_object_agg(a.key, CASE WHEN a.ends AND a.state IN ('going','maybe') THEN to_jsonb('left'::text) ELSE a.value END)
               FROM (SELECT e.key, e.value, coalesce(e.value#>>'{}','') AS state,
                            split_part(e.key,'/',2) = res->>'user_id'
                              AND s->'plans'->split_part(e.key,'/',1)->>'status' IS DISTINCT FROM 'done' AS ends
                       FROM jsonb_each(s->'attendance') e) a
              WHERE NOT (a.ends AND a.state = 'interested')), '{}'::jsonb));
    $f$||arm);
  END IF;
END
$patch$;

DO $post$
DECLARE s jsonb;
BEGIN
  s:=public.trip_snapshot_fold('{"stages":{},"plans":{"p3":{"status":"done"}},"crew_summary":{"u1":{"role":"member"}},
      "attendance":{"p1/u1":"going","p2/u1":"interested","p3/u1":"maybe","p1/u2":"going"}}'::jsonb,
    '{"type":"trip.participant_left","aggregate_version":1,"payload_json":{"payload":{},"result":{"user_id":"u1"}}}'::jsonb);
  IF s ? 'unfolded' OR (s->'crew_summary') ? 'u1'
     OR s->'attendance' IS DISTINCT FROM '{"p1/u1":"left","p3/u1":"maybe","p1/u2":"going"}'::jsonb THEN RAISE EXCEPTION 'The snapshot fold does not take a departure'; END IF;
  IF has_function_privilege('anon','public.trip_apply_departure(uuid,uuid,timestamptz)','EXECUTE')
     OR has_function_privilege('authenticated','public.trip_apply_departure(uuid,uuid,timestamptz)','EXECUTE') THEN
    RAISE EXCEPTION 'trip_apply_departure must not be callable by a client'; END IF;
  IF NOT has_function_privilege('service_role','public.trip_apply_departure(uuid,uuid,timestamptz)','EXECUTE') THEN
    RAISE EXCEPTION 'The server cannot call trip_apply_departure'; END IF;
  IF position('v_result := public.trip_apply_departure(' IN pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure))=0 THEN
    RAISE EXCEPTION 'The Trips kernel does not know LEAVE_TRIP'; END IF;
  IF position('m.status = ''accepted''' IN pg_get_functiondef('public.trail_fare_over(uuid)'::regprocedure))=0 THEN
    RAISE EXCEPTION 'trail_fare_over still counts somebody who left as a traveler'; END IF;
END
$post$;
COMMIT;
