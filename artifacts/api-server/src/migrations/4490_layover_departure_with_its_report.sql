-- A reported delay is counted from the departure the layover had before the first report. Tested by
-- src/test/db/layoverDecisions.db.test.ts.
--
-- The server stored the new departure first and the report of it afterwards. The original departure is written down in the
-- first report, so between the two steps it was nowhere: a second report that looked then, or came after a report that was
-- never stored, took the departure that had already moved for the original one. The delay was zero, and every later delay of
-- that flight was counted from the wrong time.
--
-- From here:
--   layover_disruption_move   stores the new departure (and boarding time, when one was given) together with its report, or
--                             neither. The caller names what it decided from: the times of the layover and the last report.
--                               result  recorded (with the layover as it is now) | changed (one of the two is another by
--                                       now: nothing was written, the caller looks and decides again) | ended (it is not
--                                       one of this traveller's live layovers)
-- So the original departure is the one the layover has while it holds no report, and the first report fixes it for good.
-- The function locks the row of the layover first, as the functions of 4477 do.
--
-- Rows: none is changed here. A layover whose first report was stored with a wrong original departure keeps it.
-- The earlier server works on with it, as before; it does not call this function. The server that calls it works without it
-- too, in two steps as before. Safe to run again.
-- Rollback: db/rollback/2026-12-29-4490-layover-departure-with-its-report-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE installed text;
BEGIN
  IF to_regclass('public.layover_sessions') IS NULL OR to_regclass('public.layover_events') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4490): layovers and their events must exist';
  END IF;
  -- Nothing is replaced that is not the text of this file.
  SELECT string_agg(md5(prosrc),',') INTO installed FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='layover_disruption_move';
  IF installed IS NOT NULL AND installed<>'66718bcedc526af1ab3e4038a901a0b8' THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4490): layover_disruption_move is not a text this file knows (found %)',installed;
  END IF;
END
$guard$;

-- p_seen: the last report the server has read, null when there was none. p_times: the arrival_time, departure_time and
-- boarding_time it has read. p_new: the new departure_time; a boarding_time only when that changes too, null to take it away.
CREATE OR REPLACE FUNCTION public.layover_disruption_move(p_session uuid,p_user uuid,p_seen uuid,p_times jsonb,p_new jsonb,p_metadata jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE s public.layover_sessions; newest record; made uuid;
BEGIN
  SELECT * INTO s FROM public.layover_sessions WHERE id=p_session AND user_id=p_user AND status IN ('active','returning') FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','ended'); END IF;
  SELECT id,created_at INTO newest FROM public.layover_events
    WHERE session_id=p_session AND user_id=p_user AND event_type='session_updated' AND jsonb_typeof(metadata->'disruption')='object'
    ORDER BY created_at DESC,id DESC LIMIT 1;
  IF newest.id IS DISTINCT FROM p_seen OR (s.arrival_time,s.departure_time,s.boarding_time) IS DISTINCT FROM
     ((p_times->>'arrival_time')::timestamptz,(p_times->>'departure_time')::timestamptz,(p_times->>'boarding_time')::timestamptz) THEN
    RETURN jsonb_build_object('result','changed');
  END IF;
  UPDATE public.layover_sessions SET departure_time=(p_new->>'departure_time')::timestamptz,
      boarding_time=CASE WHEN p_new ? 'boarding_time' THEN (p_new->>'boarding_time')::timestamptz ELSE boarding_time END,updated_at=now()
    WHERE id=p_session RETURNING * INTO s;
  -- Always after the one before it, also when the clock was set back.
  INSERT INTO public.layover_events(session_id,user_id,event_type,metadata,created_at)
    VALUES(p_session,p_user,'session_updated',p_metadata,greatest(clock_timestamp(),newest.created_at+interval '1 microsecond')) RETURNING id INTO made;
  RETURN jsonb_build_object('result','recorded','id',made,'session',to_jsonb(s));
END $$;

REVOKE ALL ON FUNCTION public.layover_disruption_move(uuid,uuid,uuid,jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.layover_disruption_move(uuid,uuid,uuid,jsonb,jsonb,jsonb) TO service_role;

DO $post$
BEGIN
  IF (SELECT string_agg(md5(prosrc),',') FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='layover_disruption_move') IS DISTINCT FROM '66718bcedc526af1ab3e4038a901a0b8' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4490): layover_disruption_move was not written as expected';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.oid='public.layover_disruption_move(uuid,uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure AND g.grantee<>f.proowner AND g.grantee<>'service_role'::regrole)
     OR NOT has_function_privilege('service_role','public.layover_disruption_move(uuid,uuid,uuid,jsonb,jsonb,jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4490): only the server may store a report';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
