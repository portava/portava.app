-- One place decides who is in a layover crew: forming one and joining one.
-- Tested by src/test/db/layoverCrewDecisions.db.test.ts.
--
-- Until now the server looked first and wrote afterwards, and nothing held the crew or the traveller in between:
--
--   1  Two travellers who took the last place at the same moment both got it.
--   2  A double tap on 'Create crew' made two crews, and one traveller could join two crews from two devices.
--   3  Whoever joined while the owner closed the crew was told that they were in.
--   4  Whoever had left and joined again was told that they were in, and was not: their row stayed marked as left.
--
-- From here:
--   layover_crew_create   forms a crew with its owner. The same request again from the same layover gets the crew that is
--                         there, `changed` false. Whoever is in another crew is told so.
--   layover_crew_join     joins, or joins again after leaving. Decides about the city, a block with anybody in the crew, the
--                         places and an earlier crew of the traveller, at the moment at which it writes.
-- Both take one lock for the traveller (4478); joining then holds the crew, for which the owner's closing waits, and the
-- other way round. Somebody whose layover has ended, or whose flight has left, is in no crew and takes no place; a crew whose
-- founder's layover is over is closed. The server reads it the same way. Joining marks such members as gone, so that what
-- they left behind in the crew (a shared place, a split plan) goes with them, as it does when they leave.
-- A stored departure time that has passed may still be corrected, because the flight was only late. So whoever goes on to
-- another crew is marked as gone from the one that was out of sight, and one they founded is closed: it does not come back.
--
--   result   ok | layover_over | already_in_a_crew | crew_unavailable | city_mismatch | crew_full
--            crew_unavailable is also the answer when a block stands in the way: nobody is told of one.
--   changed  true for the one call that made the difference
--   crew     the crew as it is stored, with `ok`
--
-- Rows that are there: a crew that is open although its owner has left (the closing had failed) or although the owner's
-- layover is over is closed. Nobody could answer for its return time, and it would have gone at its own end within hours.
-- Members are left as they are. How many crews were closed is told.
--
-- The server that is running keeps working as before; the new one also runs without this file, with the first three faults
-- still open when two requests meet. Safe to run again.
-- Rollback: db/rollback/2026-12-28-4478-layover-crew-decisions-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE
  known record;
  found text;
BEGIN
  IF to_regclass('public.layover_crews') IS NULL OR to_regclass('public.layover_crew_members') IS NULL
     OR to_regclass('public.layover_sessions') IS NULL OR to_regclass('public.blocks') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4478): the tables of layovers, crews or blocks are missing';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.layover_crew_members'::regclass AND contype='p' AND pg_get_constraintdef(oid)='PRIMARY KEY (crew_id, user_id)') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4478): a traveller must have one row in a crew';
  END IF;
  -- Nothing is replaced that is not the text of this file.
  FOR known IN SELECT * FROM (VALUES
      ('layover_crew_create','163c2b02d8dc351f16fedfde59836952'),('layover_crew_join','ce0f6cc8a440cafe014205b31e6ac633')) v(name,body) LOOP
    SELECT string_agg(md5(prosrc),',') INTO found FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=known.name;
    IF found<>known.body THEN RAISE EXCEPTION 'PRECONDITION FAILED (4478): % is not a text this file knows (found %)',known.name,found; END IF;
  END LOOP;
END
$guard$;

CREATE OR REPLACE FUNCTION public.layover_crew_create(p_user uuid,p_session uuid,p_city text,p_airport_ref text,p_title text,
  p_meeting_point text,p_max_members integer,p_expires_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  c public.layover_crews; moment timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user::text,4478));
  moment := clock_timestamp();
  IF NOT EXISTS (SELECT FROM public.layover_sessions s WHERE s.id=p_session AND s.user_id=p_user AND s.status IN ('active','returning') AND s.departure_time>moment) THEN
    RETURN jsonb_build_object('result','layover_over','changed',false);
  END IF;
  -- The crew the traveller is in: the newest, should there be two from before this file.
  SELECT k.* INTO c FROM public.layover_crew_members m JOIN public.layover_crews k ON k.id=m.crew_id
      JOIN public.layover_sessions own ON own.id=m.session_id JOIN public.layover_sessions founder ON founder.id=k.created_session_id
    WHERE m.user_id=p_user AND m.left_at IS NULL AND k.status<>'disbanded' AND k.expires_at>moment
      AND own.status IN ('active','returning') AND own.departure_time>moment AND founder.status IN ('active','returning') AND founder.departure_time>moment
    ORDER BY k.created_at DESC LIMIT 1;
  IF FOUND THEN
    IF c.created_by=p_user AND c.created_session_id=p_session AND c.title=p_title AND c.meeting_point_label IS NOT DISTINCT FROM p_meeting_point AND c.max_members=p_max_members THEN
      RETURN jsonb_build_object('result','ok','changed',false,'crew',to_jsonb(c));
    END IF;
    RETURN jsonb_build_object('result','already_in_a_crew','changed',false);
  END IF;
  -- No crew of theirs runs now, but one may be out of sight: see the head. Rows are held in one order, here and in joining.
  UPDATE public.layover_crews k SET status='disbanded',updated_at=moment WHERE k.created_by=p_user AND k.status<>'disbanded' AND k.expires_at>moment;
  PERFORM FROM public.layover_crew_members m WHERE m.user_id=p_user AND m.left_at IS NULL ORDER BY m.crew_id,m.user_id FOR NO KEY UPDATE;
  UPDATE public.layover_crew_members m SET left_at=moment FROM public.layover_crews k
    WHERE k.id=m.crew_id AND m.user_id=p_user AND m.left_at IS NULL AND k.expires_at>moment;
  INSERT INTO public.layover_crews(city,airport_ref,created_by,created_session_id,title,meeting_point_label,status,max_members,expires_at)
    VALUES(p_city,p_airport_ref,p_user,p_session,p_title,p_meeting_point,'open',p_max_members,p_expires_at) RETURNING * INTO c;
  INSERT INTO public.layover_crew_members(crew_id,user_id,session_id,role) VALUES(c.id,p_user,p_session,'owner');
  RETURN jsonb_build_object('result','ok','changed',true,'crew',to_jsonb(c));
END $$;

CREATE OR REPLACE FUNCTION public.layover_crew_join(p_user uuid,p_session uuid,p_crew uuid,p_city text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  c public.layover_crews; moment timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user::text,4478));
  -- Not FOR UPDATE: a plan or a share that is being stored in this crew only refers to it and need not wait.
  SELECT * INTO c FROM public.layover_crews WHERE id=p_crew FOR NO KEY UPDATE;
  moment := clock_timestamp();
  IF NOT EXISTS (SELECT FROM public.layover_sessions s WHERE s.id=p_session AND s.user_id=p_user AND s.status IN ('active','returning') AND s.departure_time>moment) THEN
    RETURN jsonb_build_object('result','layover_over','changed',false);
  END IF;
  IF EXISTS (SELECT FROM public.layover_crew_members m JOIN public.layover_crews k ON k.id=m.crew_id
      JOIN public.layover_sessions own ON own.id=m.session_id JOIN public.layover_sessions founder ON founder.id=k.created_session_id
    WHERE m.user_id=p_user AND m.crew_id IS DISTINCT FROM p_crew AND m.left_at IS NULL AND k.status<>'disbanded' AND k.expires_at>moment
      AND own.status IN ('active','returning') AND own.departure_time>moment AND founder.status IN ('active','returning') AND founder.departure_time>moment) THEN
    RETURN jsonb_build_object('result','already_in_a_crew','changed',false);
  END IF;
  IF c.id IS NULL OR c.status<>'open' OR c.expires_at<=moment
     OR NOT EXISTS (SELECT FROM public.layover_sessions s WHERE s.id=c.created_session_id AND s.status IN ('active','returning') AND s.departure_time>moment) THEN
    RETURN jsonb_build_object('result','crew_unavailable','changed',false);
  END IF;
  IF c.city<>p_city THEN RETURN jsonb_build_object('result','city_mismatch','changed',false); END IF;
  IF EXISTS (SELECT FROM public.blocks b JOIN (SELECT m.user_id FROM public.layover_crew_members m WHERE m.crew_id=p_crew AND m.left_at IS NULL UNION SELECT c.created_by) o
      ON (b.blocker_id=p_user AND b.blocked_id=o.user_id) OR (b.blocker_id=o.user_id AND b.blocked_id=p_user)) THEN
    RETURN jsonb_build_object('result','crew_unavailable','changed',false);
  END IF;
  PERFORM FROM public.layover_crew_members m WHERE (m.crew_id=p_crew OR m.user_id=p_user) AND m.left_at IS NULL ORDER BY m.crew_id,m.user_id FOR NO KEY UPDATE;
  -- Somebody who is in already changes nothing, for the others neither: only a real joining marks those who are gone.
  IF EXISTS (SELECT FROM public.layover_crew_members m JOIN public.layover_sessions s ON s.id=m.session_id
      WHERE m.crew_id=p_crew AND m.user_id=p_user AND m.left_at IS NULL AND s.status IN ('active','returning') AND s.departure_time>moment) THEN
    RETURN jsonb_build_object('result','ok','changed',false,'crew',to_jsonb(c));
  END IF;
  UPDATE public.layover_crew_members m SET left_at=moment FROM public.layover_sessions s
    WHERE m.crew_id=p_crew AND m.left_at IS NULL AND s.id=m.session_id AND NOT (s.status IN ('active','returning') AND s.departure_time>moment);
  IF (SELECT count(*) FROM public.layover_crew_members m WHERE m.crew_id=p_crew AND m.left_at IS NULL)>=c.max_members THEN
    RETURN jsonb_build_object('result','crew_full','changed',false);
  END IF;
  UPDATE public.layover_crews k SET status='disbanded',updated_at=moment WHERE k.created_by=p_user AND k.id<>p_crew AND k.status<>'disbanded' AND k.expires_at>moment;
  UPDATE public.layover_crew_members m SET left_at=moment FROM public.layover_crews k
    WHERE k.id=m.crew_id AND m.user_id=p_user AND m.crew_id<>p_crew AND m.left_at IS NULL AND k.expires_at>moment;
  INSERT INTO public.layover_crew_members(crew_id,user_id,session_id,role,joined_at) VALUES(p_crew,p_user,p_session,'member',moment)
    ON CONFLICT (crew_id,user_id) DO UPDATE SET session_id=excluded.session_id,joined_at=excluded.joined_at,left_at=NULL;
  RETURN jsonb_build_object('result','ok','changed',true,'crew',to_jsonb(c));
END $$;
REVOKE ALL ON FUNCTION public.layover_crew_create(uuid,uuid,text,text,text,text,integer,timestamptz),public.layover_crew_join(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.layover_crew_create(uuid,uuid,text,text,text,text,integer,timestamptz),public.layover_crew_join(uuid,uuid,uuid,text) TO service_role;

DO $rows$
DECLARE closed integer;
BEGIN
  UPDATE public.layover_crews c SET status='disbanded',updated_at=now()
    WHERE c.status<>'disbanded'
      AND (EXISTS (SELECT FROM public.layover_crew_members m WHERE m.crew_id=c.id AND m.role='owner' AND m.left_at IS NOT NULL)
        OR EXISTS (SELECT FROM public.layover_sessions s WHERE s.id=c.created_session_id AND s.status NOT IN ('active','returning')));
  GET DIAGNOSTICS closed = ROW_COUNT;
  RAISE NOTICE '4478: % crew(s) without their founder closed',closed;
END
$rows$;

DO $post$
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND (proname::text,md5(prosrc)) IN
       (('layover_crew_create','163c2b02d8dc351f16fedfde59836952'),('layover_crew_join','ce0f6cc8a440cafe014205b31e6ac633')))<>2 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4478): a function was not written as expected';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.pronamespace='public'::regnamespace AND f.proname IN ('layover_crew_create','layover_crew_join')
         AND g.grantee<>f.proowner AND g.grantee<>'service_role'::regrole) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4478): only the server may form or join a crew for somebody';
  END IF;
  IF NOT has_function_privilege('service_role','public.layover_crew_create(uuid,uuid,text,text,text,text,integer,timestamptz)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.layover_crew_join(uuid,uuid,uuid,text)','EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4478): the server cannot form or join a crew';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
