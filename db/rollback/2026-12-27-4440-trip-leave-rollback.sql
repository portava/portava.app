-- Undoes 4440_trip_leave.sql. Run it after the rollbacks of 4471 and 4441 and before those of 4395, 4343, 4329
-- and 4328.
-- People who left stay 'left': 4328 and 4329 understand those rows, and the organizer can still invite them again.
-- This undoes the database only. While a 'left' row exists, no server may run that is older than the one that filters on
-- the accepted status (commits 0baec10df and 1d72c0f8c, or a merge that holds them): an older one asks only for the role
-- and shows the trip again to everybody who left. These rows also come from a declined return invitation (4328). Count:
--      SELECT count(*) FROM public.trip_members WHERE status='left';
-- To start an older server all the same, run this file, then 2026-12-27-4440-return-to-previous-server.sql. It keeps the
-- rows in a table of their own and takes them off trip_members. 2026-12-27-4440-rows-back-after-previous-server.sql puts
-- them back.
-- Events and receipts stay. The snapshot fold keeps the event name, so replays stay exact.
-- Afterwards the server answers that leaving is not available and writes nothing.
-- Do not run it while people who left still have an unfinished Trail payment: trail_fare_over then counts them as
-- travelers again. It refuses while there is one.
BEGIN;
-- 4441 keeps a notice for the organizer with each departure of this file.
DO $order$ BEGIN
 IF to_regprocedure('public.queue_trip_departure_notice()') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4441 before 4440'; END IF;
END $order$;
SET LOCAL lock_timeout = '3s';
DO $undo$
DECLARE body text:=pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure); part record;
  seat constant text:=$f$m.role::text IN ('owner','member') AND m.status = 'accepted'$f$;
BEGIN
  IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'trip_apply_departure is not installed';
  END IF;
  -- 4471 adds to this function, and its rollback knows only the text that 4440 left.
  IF position('-- 4471. A proposal' IN body)>0 THEN RAISE EXCEPTION 'Roll back 4471 before 4440'; END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.trip_apply_departure(uuid,uuid,timestamptz)'::regprocedure)
     IS DISTINCT FROM 'd200b5aa333b40b43a3225c39290e3c2' THEN RAISE EXCEPTION 'trip_apply_departure is not the reviewed body'; END IF;
  IF EXISTS (SELECT FROM public.trail_fare_instructions g JOIN public.trip_members m ON m.trip_id=g.trip_id AND m.user_id=g.payer
             WHERE m.status='left' AND g.claimed_at IS NOT NULL AND NOT public.trail_fare_settled(g.id) AND NOT public.trail_fare_payment_ended(g.id)) THEN
    RAISE EXCEPTION 'Somebody who left still has an unfinished Trail payment. Settle it before rollback'; END IF;
  FOR part IN SELECT * FROM (VALUES
    ($new$WHEN 'DECLINE_INVITE' THEN 'invited' WHEN 'LEAVE_TRIP' THEN 'crew'$new$,
     $old$WHEN 'DECLINE_INVITE' THEN 'invited'$old$),
    ($new$      WHEN 'LEAVE_TRIP' THEN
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

$new$,$old$$old$),
    ($new$        IF v_member.status = 'left' THEN -- leave trip: a role is given to somebody who is on it
          RETURN jsonb_build_object('ok', false, 'reason', 'TRIP_PARTICIPANT_NOT_FOUND', 'contract_version', 2);
        END IF;
$new$,$old$$old$)
  ) edits(needle,replacement) LOOP
    IF length(body)-length(replace(body,part.needle,''))<>length(part.needle) THEN
      RAISE EXCEPTION 'Unexpected Trips kernel near %',left(part.needle,80); END IF;
    body:=replace(body,part.needle,part.replacement);
  END LOOP;
  IF position('LEAVE_TRIP' IN body)>0 THEN RAISE EXCEPTION 'The Trips kernel still knows LEAVE_TRIP'; END IF;
  EXECUTE body;

  body:=pg_get_functiondef('public.trail_fare_over(uuid)'::regprocedure);
  IF length(body)-length(replace(body,seat,''))<>length(seat) THEN RAISE EXCEPTION 'Unexpected trail_fare_over'; END IF;
  EXECUTE replace(body,seat,$f$m.role::text IN ('owner','member')$f$);
END
$undo$;
DROP FUNCTION public.trip_apply_departure(uuid,uuid,timestamptz);
DELETE FROM public.schema_migration_ledger WHERE filename='4440_trip_leave.sql';
COMMIT;
