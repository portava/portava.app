-- One place decides about a layover when two requests meet: the start, the stops of its plan, a reported disruption, and
-- the Safe Return timer of its way back. Tested by src/test/db/layoverDecisions.db.test.ts.
--
-- Until now the server looked first and wrote afterwards, and nothing held the layover in between:
--
--   1  Starting a layover again after a lost reply made a second one, also in the plan of the trip.
--   2  An idea that was tapped twice was in the plan twice, two stops got the same place in the order, and a stop that was
--      being added came back after the traveller had turned back to the airport, or was stored on a layover that had ended.
--   3  A delay that was reported before a cancellation and stored after it made the cancelled flight a late one again.
--   4  A layover could have one Safe Return timer ever. After a cancelled one, or on a second trip into the city, there was
--      no timer any more.
--
-- From here:
--   layover_session_start      gives back the traveller's own live layover when everything they typed is the same, also about
--                              their bags and their connection: its `session_created` event says what that was. `existed`
--                              says so. Anything else that was typed is another layover, as before.
--   layover_plan_stop_write    adds a stop, or changes one (`p_stop` has its id), while it holds the layover.
--                                result  added | updated | present (the idea is in the plan already) | full | returning
--                                        (a place outside the airport, on the way back; once the traveller was back
--                                        and reports leaving the airport again it can be added) | ended | not_found
--   layover_disruption_record  stores a report only on the last one that the server has seen. Otherwise it answers with the
--                              one that is there now, and the server decides again from that.
--   layover_safe_return_links  is keyed by the timer. A layover can have several, one after the other. The newest is the
--                              current one, and the returns that were made stay on record with the deadline they had.
--   layover_safe_return_link_next  is the only way to a link when the layover has one already. It clears the link of a timer
--                              that ended before it was started. The guard of 3893 refuses while the timer of one is open.
-- The functions lock the row of the layover before they look, and layover_session_start a lock of its own for the traveller.
--
-- Rows that are there: none is changed. Every layover has at most one timer today, so its row fits the new key. Ideas that
-- are in a plan twice stay there; whoever wants one of them gone can remove it.
--
-- The server that is running keeps working: it calls none of the functions. It can read one link of a layover only, and it
-- gets no second one: for the link it adds by itself the guard refuses with the code that the old key had. The server that
-- calls the functions works without this file too: it looks and writes as before. Apply this first. Once the new server has
-- made second timers, a layover that has one is not read by the older server until it is over.
-- Safe to run again.
-- Rollback: db/rollback/2026-12-28-4477-layover-decisions-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE
  known record;
  found text;
BEGIN
  IF to_regclass('public.layover_sessions') IS NULL OR to_regclass('public.layover_plan_stops') IS NULL OR to_regclass('public.layover_events') IS NULL
     OR to_regclass('public.layover_safe_return_links') IS NULL OR to_regclass('public.safe_return_sessions') IS NULL OR to_regclass('public.layover_checkpoints') IS NULL
     OR to_regprocedure('public.layover_safe_return_link_guard()') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4477): layovers, their plans, their events, their checkpoints (2992) and their Safe Return links (3893) must exist';
  END IF;
  -- Nothing is replaced that is not a text this file knows: its own, or for the guard the one of 3893.
  FOR known IN SELECT * FROM (VALUES
      ('layover_session_start',ARRAY['bdd7dda6b8391fcfa605a66ff0824124']),('layover_plan_stop_write',ARRAY['85f3ebc2ef10369d8115056bc6a74c3a']),('layover_disruption_record',ARRAY['6644264e790e174847472da0dec0e8d2']),
      ('layover_safe_return_link_next',ARRAY['b7d78a98f3f3ce7d4e8f465a0b7a9e43']),('layover_safe_return_link_guard',ARRAY['1c822cb35e08424c26600d4a61b4b94c','106e4be3129cfb9ee8874b1a58a29e37'])) v(name,bodies) LOOP
    SELECT string_agg(md5(prosrc),',') INTO found FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=known.name;
    IF NOT found=ANY(known.bodies) THEN RAISE EXCEPTION 'PRECONDITION FAILED (4477): % is not a text this file knows (found %)',known.name,found; END IF;
  END LOOP;
  SELECT pg_get_constraintdef(oid) INTO found FROM pg_constraint WHERE conrelid='public.layover_safe_return_links'::regclass AND contype='p';
  IF found IS NULL OR found NOT IN ('PRIMARY KEY (layover_session_id)','PRIMARY KEY (safe_return_session_id)') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4477): layover_safe_return_links has another key (%)',found;
  END IF;
  IF to_regclass('public.layover_safe_return_links_layover_idx') IS NOT NULL AND pg_get_indexdef(to_regclass('public.layover_safe_return_links_layover_idx'))
     <>'CREATE INDEX layover_safe_return_links_layover_idx ON public.layover_safe_return_links USING btree (layover_session_id, created_at DESC)' THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4477): another index has the name of this file';
  END IF;
END
$guard$;

-- p_session: the columns of the new layover, all of them given. p_event: what its `session_created` event says; `stated` in it
-- is what was typed about bags and the connection, which are stored with a version of their own afterwards.
CREATE OR REPLACE FUNCTION public.layover_session_start(p_user uuid,p_session jsonb,p_event jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE n public.layover_sessions; s public.layover_sessions;
BEGIN
  n := jsonb_populate_record(NULL::public.layover_sessions,p_session);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user::text,4477));
  SELECT * INTO s FROM public.layover_sessions o WHERE o.user_id=p_user AND o.status IN ('active','returning')
    AND (o.arrival_time,o.departure_time,o.flight_type,o.immigration_required,o.lounge_access,o.wants_to_leave,o.comfort_level,o.vibe_chips)
      =(n.arrival_time,n.departure_time,n.flight_type,n.immigration_required,n.lounge_access,n.wants_to_leave,n.comfort_level,n.vibe_chips)
    AND (o.trip_id,o.boarding_time,o.manual_airport_name,o.manual_city,o.manual_country,o.manual_iata)
      IS NOT DISTINCT FROM (n.trip_id,n.boarding_time,n.manual_airport_name,n.manual_city,n.manual_country,n.manual_iata)
    -- Declared details rewrite the column, so the bags that were typed are in `stated`.
    AND (o.checked_bags=n.checked_bags OR p_event->'stated'->'checkedBags' IS NOT NULL)
    -- An airport whose row could not be stored the first time has none here.
    AND coalesce(o.airport_id=n.airport_id,true)
    AND p_event->'stated' IS NOT DISTINCT FROM (SELECT e.metadata->'stated' FROM public.layover_events e
      WHERE e.session_id=o.id AND e.user_id=p_user AND e.event_type='session_created' ORDER BY e.created_at LIMIT 1)
    ORDER BY o.created_at DESC LIMIT 1;
  IF FOUND THEN RETURN jsonb_build_object('existed',true,'session',to_jsonb(s)); END IF;
  INSERT INTO public.layover_sessions(user_id,airport_id,trip_id,arrival_time,departure_time,boarding_time,flight_type,immigration_required,checked_bags,
      lounge_access,wants_to_leave,comfort_level,vibe_chips,manual_airport_name,manual_city,manual_country,manual_iata,canonical_city_id,status)
    VALUES(p_user,n.airport_id,n.trip_id,n.arrival_time,n.departure_time,n.boarding_time,n.flight_type,n.immigration_required,n.checked_bags,
      n.lounge_access,n.wants_to_leave,n.comfort_level,n.vibe_chips,n.manual_airport_name,n.manual_city,n.manual_country,n.manual_iata,n.canonical_city_id,'active')
    RETURNING * INTO s;
  INSERT INTO public.layover_events(session_id,user_id,event_type,metadata) VALUES(s.id,p_user,'session_created',p_event);
  RETURN jsonb_build_object('existed',false,'session',to_jsonb(s));
END $$;

-- p_stop: the columns of a new stop, or the id of one that is there and what changes in it.
CREATE OR REPLACE FUNCTION public.layover_plan_stop_write(p_session uuid,p_user uuid,p_stop jsonb,p_most integer) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE now_is text; began timestamptz; back boolean := false; o public.layover_plan_stops; n public.layover_plan_stops; stops integer; place integer;
BEGIN
  SELECT status INTO now_is FROM public.layover_sessions WHERE id=p_session AND user_id=p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
  IF now_is NOT IN ('active','returning') THEN RETURN jsonb_build_object('result','ended','status',now_is); END IF;
  IF now_is='returning' THEN
    -- The status stays when a way back is over. After it the traveller is in the city again once they reported being at the
    -- airport and then leaving it.
    SELECT greatest((SELECT max(return_started_at) FROM public.layover_safe_return_links WHERE layover_session_id=p_session),
      (SELECT max(created_at) FROM public.layover_events WHERE session_id=p_session AND event_type='safe_return_aborted')) INTO began;
    back := NOT coalesce((SELECT c.checkpoint_type='LANDSIDE_EXIT' AND EXISTS (SELECT 1 FROM public.layover_checkpoints r
          WHERE r.session_id=p_session AND r.checkpoint_type='AIRPORT_REENTRY' AND r.expires_at>clock_timestamp() AND r.observed_at>began)
        FROM public.layover_checkpoints c WHERE c.session_id=p_session AND c.checkpoint_type IN ('LANDSIDE_EXIT','AIRPORT_REENTRY') AND c.expires_at>clock_timestamp()
        ORDER BY c.observed_at DESC LIMIT 1),false);
  END IF;
  IF p_stop ? 'id' THEN
    SELECT * INTO o FROM public.layover_plan_stops WHERE id=(p_stop->>'id')::uuid AND session_id=p_session FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
    n := jsonb_populate_record(o,p_stop);
    -- A stop outside that is there already can still be corrected; none is made on the way back.
    IF back AND o.inside_airport AND NOT n.inside_airport THEN RETURN jsonb_build_object('result','returning'); END IF;
    UPDATE public.layover_plan_stops SET title=n.title,description=n.description,duration_min=n.duration_min,travel_min=n.travel_min,
        location_label=n.location_label,inside_airport=n.inside_airport,lat=n.lat,lng=n.lng,updated_at=clock_timestamp() WHERE id=o.id;
    RETURN jsonb_build_object('result','updated','id',o.id);
  END IF;
  n := jsonb_populate_record(NULL::public.layover_plan_stops,p_stop);
  IF n.recommendation_id IS NOT NULL THEN
    SELECT * INTO o FROM public.layover_plan_stops WHERE session_id=p_session AND recommendation_id=n.recommendation_id ORDER BY stop_order,created_at LIMIT 1;
    IF FOUND THEN RETURN jsonb_build_object('result','present','id',o.id); END IF;
  END IF;
  IF back AND NOT n.inside_airport THEN RETURN jsonb_build_object('result','returning'); END IF;
  SELECT count(*),coalesce(max(stop_order)+1,0) INTO stops,place FROM public.layover_plan_stops WHERE session_id=p_session;
  IF stops>=p_most THEN RETURN jsonb_build_object('result','full'); END IF;
  INSERT INTO public.layover_plan_stops(session_id,title,description,stop_order,duration_min,travel_min,location_label,inside_airport,lat,lng,place_id,recommendation_id,source)
    VALUES(p_session,n.title,n.description,place,n.duration_min,n.travel_min,n.location_label,n.inside_airport,n.lat,n.lng,n.place_id,n.recommendation_id,n.source)
    RETURNING * INTO o;
  RETURN jsonb_build_object('result','added','id',o.id);
END $$;

-- p_seen: the last report the server has read, null when there was none.
CREATE OR REPLACE FUNCTION public.layover_disruption_record(p_session uuid,p_user uuid,p_seen uuid,p_metadata jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE newest record; made uuid;
BEGIN
  PERFORM 1 FROM public.layover_sessions WHERE id=p_session AND user_id=p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
  SELECT id,metadata,created_at INTO newest FROM public.layover_events
    WHERE session_id=p_session AND user_id=p_user AND event_type='session_updated' AND jsonb_typeof(metadata->'disruption')='object'
    ORDER BY created_at DESC,id DESC LIMIT 1;
  IF newest.id IS DISTINCT FROM p_seen THEN
    RETURN jsonb_build_object('result','changed','id',newest.id,'metadata',newest.metadata,'created_at',newest.created_at);
  END IF;
  -- Always after the one before it, also when the clock was set back.
  INSERT INTO public.layover_events(session_id,user_id,event_type,metadata,created_at)
    VALUES(p_session,p_user,'session_updated',p_metadata,greatest(clock_timestamp(),newest.created_at+interval '1 microsecond')) RETURNING id INTO made;
  RETURN jsonb_build_object('result','recorded','id',made);
END $$;

-- p_link: the columns of the link for a new timer. The guard below decides whether it can be there.
CREATE OR REPLACE FUNCTION public.layover_safe_return_link_next(p_link jsonb) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE n public.layover_safe_return_links;
BEGIN
  n := jsonb_populate_record(NULL::public.layover_safe_return_links,p_link);
  PERFORM 1 FROM public.layover_sessions WHERE id=n.layover_session_id FOR UPDATE; -- before its links, as whoever holds the layover does
  DELETE FROM public.layover_safe_return_links l USING public.safe_return_sessions s WHERE l.layover_session_id=n.layover_session_id AND l.user_id=n.user_id
    AND l.return_started_at IS NULL AND s.id=l.safe_return_session_id AND s.status IN ('safe','cancelled');
  PERFORM set_config('portava.next_safe_return',n.safe_return_session_id::text,true);
  INSERT INTO public.layover_safe_return_links(layover_session_id,safe_return_session_id,user_id,certified_deadline,certification)
    VALUES(n.layover_session_id,n.safe_return_session_id,n.user_id,n.certified_deadline,n.certification);
  RETURN n.safe_return_session_id;
END $$;

-- The text of 3893, the last checks of an INSERT, and the deadline of a timer that has ended.
CREATE OR REPLACE FUNCTION public.layover_safe_return_link_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.layover_sessions WHERE id=NEW.layover_session_id AND user_id=NEW.user_id)
     OR NOT EXISTS (SELECT 1 FROM public.safe_return_sessions WHERE id=NEW.safe_return_session_id AND user_id=NEW.user_id) THEN
    RAISE EXCEPTION 'layover_safe_return_owner_mismatch';
  END IF;
  IF TG_OP='INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM public.safe_return_sessions WHERE id=NEW.safe_return_session_id AND status='pending' AND timer_end_at=NEW.certified_deadline)
       OR NEW.return_started_at IS NOT NULL THEN RAISE EXCEPTION 'layover_safe_return_reservation_invalid'; END IF;
    -- 4477: one open timer for a layover. Its row is held, so two at once see each other.
    PERFORM 1 FROM public.layover_sessions WHERE id=NEW.layover_session_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.layover_safe_return_links l JOIN public.safe_return_sessions s ON s.id=l.safe_return_session_id
        WHERE l.layover_session_id=NEW.layover_session_id AND s.status NOT IN ('safe','cancelled')) THEN
      RAISE EXCEPTION 'layover_safe_return_timer_open' USING ERRCODE='23505';
    END IF;
    -- A server that does not know of several gets the answer of the old key.
    IF current_setting('portava.next_safe_return',true) IS DISTINCT FROM NEW.safe_return_session_id::text
       AND EXISTS (SELECT 1 FROM public.layover_safe_return_links WHERE layover_session_id=NEW.layover_session_id) THEN
      RAISE EXCEPTION 'layover_safe_return_has_a_timer' USING ERRCODE='23505';
    END IF;
  ELSE
    IF NEW.layover_session_id<>OLD.layover_session_id OR NEW.safe_return_session_id<>OLD.safe_return_session_id
       OR NEW.user_id<>OLD.user_id OR NEW.created_at<>OLD.created_at OR NEW.certified_deadline>OLD.certified_deadline
       OR (OLD.return_started_at IS NOT NULL AND NEW.return_started_at IS DISTINCT FROM OLD.return_started_at) THEN
      RAISE EXCEPTION 'layover_safe_return_link_immutable';
    END IF;
    IF NEW.return_started_at IS DISTINCT FROM OLD.return_started_at AND NOT EXISTS
       (SELECT 1 FROM public.safe_return_sessions WHERE id=NEW.safe_return_session_id AND status='active' AND timer_start_at=NEW.return_started_at) THEN
      RAISE EXCEPTION 'layover_safe_return_start_not_observed';
    END IF;
    IF NEW.certified_deadline<OLD.certified_deadline THEN
      IF EXISTS (SELECT 1 FROM public.safe_return_sessions WHERE id=NEW.safe_return_session_id AND status IN ('safe','cancelled')) THEN RETURN NULL; END IF; -- the row stays as it is
      UPDATE public.safe_return_sessions SET timer_end_at=least(timer_end_at,NEW.certified_deadline), updated_at=now()
        WHERE id=NEW.safe_return_session_id AND status IN ('pending','active','missed');
    END IF;
  END IF;
  RETURN NEW;
END $fn$;

REVOKE ALL ON FUNCTION public.layover_session_start(uuid,jsonb,jsonb),public.layover_plan_stop_write(uuid,uuid,jsonb,integer),
  public.layover_disruption_record(uuid,uuid,uuid,jsonb),public.layover_safe_return_link_next(jsonb),public.layover_safe_return_link_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.layover_session_start(uuid,jsonb,jsonb),public.layover_plan_stop_write(uuid,uuid,jsonb,integer),
  public.layover_disruption_record(uuid,uuid,uuid,jsonb),public.layover_safe_return_link_next(jsonb) TO service_role;

-- The key of a link is its timer. The unique key on it (3893) stays as it is.
CREATE INDEX IF NOT EXISTS layover_safe_return_links_layover_idx ON public.layover_safe_return_links(layover_session_id,created_at DESC);
DO $key$
BEGIN
  IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.layover_safe_return_links'::regclass AND contype='p' AND pg_get_constraintdef(oid)='PRIMARY KEY (layover_session_id)') THEN
    ALTER TABLE public.layover_safe_return_links DROP CONSTRAINT layover_safe_return_links_pkey,
      ADD CONSTRAINT layover_safe_return_links_pkey PRIMARY KEY (safe_return_session_id);
  END IF;
END
$key$;

DO $post$
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND (proname::text,md5(prosrc)) IN
       (('layover_session_start','bdd7dda6b8391fcfa605a66ff0824124'),('layover_plan_stop_write','85f3ebc2ef10369d8115056bc6a74c3a'),('layover_disruption_record','6644264e790e174847472da0dec0e8d2'),('layover_safe_return_link_next','b7d78a98f3f3ce7d4e8f465a0b7a9e43'),('layover_safe_return_link_guard','1c822cb35e08424c26600d4a61b4b94c')))<>5 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4477): a function was not written as expected';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.pronamespace='public'::regnamespace AND f.proname IN ('layover_session_start','layover_plan_stop_write','layover_disruption_record','layover_safe_return_link_next','layover_safe_return_link_guard')
         AND g.grantee<>f.proowner AND g.grantee<>'service_role'::regrole) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4477): only the server may decide about a layover';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.layover_safe_return_links'::regclass AND conname='layover_safe_return_links_pkey'
       AND pg_get_constraintdef(oid)='PRIMARY KEY (safe_return_session_id)')
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.layover_safe_return_links'::regclass AND tgname='layover_safe_return_link_guard' AND tgenabled='O'
       AND tgfoid='public.layover_safe_return_link_guard()'::regprocedure) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4477): a layover cannot have a second timer, or could have two open ones';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
