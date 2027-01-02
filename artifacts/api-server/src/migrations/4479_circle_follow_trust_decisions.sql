-- 4479_circle_follow_trust_decisions.sql
-- Two answers that meet are decided by the database: follows, "Locate friends", meeting points and restrictions.
--
--   user_follows_not_across_block   a follow is not stored across a block, in either direction. It waits for a block that
--                                   is being placed (the lock for the pair of 4469). The words of the refusal do not name
--                                   the reason, and the server does not either.
--   locate_session_alone            a group has one open session. A second one that starts at the same moment is refused
--                                   (23505), and the server joins the first.
--   circle_meeting_point_decide     sets, changes or removes the one meeting point of a trip or event. Of two at once, the
--                                   one that was asked last stands; the other is told so ("overtaken"). The same again
--                                   changes nothing ("same"). A removal where there is no point leaves no trace.
--   circle_meeting_points_one_active   the index that holds it.
--   trust_restrictions_one_active   the same restriction (person, type, reason and end) is active once. One that names an
--                                   event is left out: there is one for each event. One without a reason too: that is what
--                                   the deletion of an account leaves, where nothing names the person or tells them apart.
--
-- Rows that are there:
--   follows across a block   go. Every block has always promised that; what is left came in while one was being placed.
--   sessions                 stay as they are. Two open ones of a group end by themselves within twelve hours.
--   meeting points           of several active ones the newest stays, the one that everybody has been shown. The others
--                            are switched off, not deleted.
--   restrictions             of several that say the same the oldest stays. The others are lifted; nobody becomes free by it.
--   circle_presence          a row without an end gets the end of its trip or event, as the server writes it from now on:
--                            a check-in was shown long after the trip. A trip or event without an end gives none. A call
--                            for help of a trip or event that is over keeps none: whoever asked still sees that they did.
-- How many of each is told.
--
-- The server that is running keeps working: the second of two meeting points or sessions at the same moment gets an error,
-- the same restriction again and a follow that meets a block too, and the first one stands. (The new server answers all of
-- these.) It needs 4469, whose lock for a pair every block takes. Safe to run again. RUN IT ONCE MORE when the new server has
-- replaced the old one: until then the old one still stores check-ins without an end.
-- Rollback: db/rollback/2026-12-28-4479-circle-follow-trust-decisions-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE
  known record;
  found text;
BEGIN
  IF to_regclass('public.blocks') IS NULL OR to_regclass('public.user_follows') IS NULL OR to_regclass('public.locate_friends_sessions') IS NULL
     OR to_regclass('public.circle_meeting_points') IS NULL OR to_regclass('public.circle_presence') IS NULL OR to_regclass('public.trust_restrictions') IS NULL
     OR (SELECT count(*) FROM pg_attribute WHERE NOT attisdropped AND (attrelid,attname::text) IN (
       (to_regclass('public.circle_presence'),'expires_at'),(to_regclass('public.circle_meeting_points'),'updated_at'),(to_regclass('public.locate_friends_sessions'),'ended_at'),
       (to_regclass('public.trust_restrictions'),'source_event_id'),(to_regclass('public.trips'),'end_date'),(to_regclass('public.events'),'ends_at')))<>6 THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4479): the tables of blocks, follows, circles, sessions or restrictions are not as this file needs them';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_trigger t JOIN pg_proc f ON f.oid=t.tgfoid WHERE t.tgrelid='public.blocks'::regclass AND t.tgname='friend_pair_blocked' AND t.tgenabled IN ('O','A')
       AND f.prosrc LIKE '%pg_advisory_xact_lock(hashtextextended(%,4469))%') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4479): a block does not take the lock for the pair, 4469 has to be installed first';
  END IF;
  -- Nothing is replaced that is not the text of this file.
  FOR known IN SELECT * FROM (VALUES
      ('follow_pair_not_blocked','d3bd780026e57b27fbc099a1002f0f42'),('locate_session_alone','dabbe78b05aa992b5ce3e9a169f19310'),('circle_meeting_point_decide','1554ae726f099240e2ae431b7da1fd04')) v(name,body) LOOP
    SELECT string_agg(md5(prosrc),',') INTO found FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=known.name;
    IF found<>known.body THEN RAISE EXCEPTION 'PRECONDITION FAILED (4479): % is not a text this file knows (found %)',known.name,found; END IF;
  END LOOP;
  SELECT string_agg(tgname||' on '||tgrelid::regclass,', ') INTO found FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('user_follows_not_across_block','locate_session_alone')
    AND (tgrelid,tgname::text,tgfoid) NOT IN (
      ('public.user_follows'::regclass,'user_follows_not_across_block',coalesce(to_regprocedure('public.follow_pair_not_blocked()')::oid,0)),
      ('public.locate_friends_sessions'::regclass,'locate_session_alone',coalesce(to_regprocedure('public.locate_session_alone()')::oid,0)));
  IF found IS NOT NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4479): another trigger has a name of this file (%)',found; END IF;
  FOR known IN SELECT * FROM (VALUES
      ('circle_meeting_points_one_active','CREATE UNIQUE INDEX circle_meeting_points_one_active ON public.circle_meeting_points USING btree (context_type, context_id) WHERE is_active'),
      ('trust_restrictions_one_active','CREATE UNIQUE INDEX trust_restrictions_one_active ON public.trust_restrictions USING btree (user_id, restriction_type, md5(reason), COALESCE(expires_at, ''infinity''::timestamp with time zone)) WHERE ((lifted_at IS NULL) AND (source_event_id IS NULL) AND (reason IS NOT NULL))')) v(name,body) LOOP
    IF to_regclass('public.'||known.name) IS NOT NULL AND pg_get_indexdef(to_regclass('public.'||known.name))<>known.body THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4479): another index has the name %',known.name;
    END IF;
  END LOOP;
END
$guard$;
-- The block first, as whoever places one takes it.
LOCK TABLE public.blocks,public.user_follows,public.locate_friends_sessions,public.circle_meeting_points,public.trust_restrictions IN SHARE ROW EXCLUSIVE MODE;

CREATE OR REPLACE FUNCTION public.follow_pair_not_blocked() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  -- The lock that a block takes for the pair (friend_pair_blocked, 4469): whoever comes second sees what the first stored.
  PERFORM pg_advisory_xact_lock(hashtextextended(least(NEW.follower_id,NEW.following_id)::text||greatest(NEW.follower_id,NEW.following_id)::text,4469));
  IF EXISTS (SELECT FROM public.blocks WHERE (blocker_id,blocked_id) IN ((NEW.follower_id,NEW.following_id),(NEW.following_id,NEW.follower_id))) THEN
    RAISE EXCEPTION 'this follow is not possible' USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION public.locate_session_alone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.ended_at IS NOT NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('locate_friends_sessions:'||NEW.group_scope_kind||':'||NEW.group_scope_id,4479));
  -- One that is over does not stand in the way, although nobody has ended it.
  IF EXISTS (SELECT FROM public.locate_friends_sessions WHERE group_scope_kind=NEW.group_scope_kind AND group_scope_id=NEW.group_scope_id
       AND ended_at IS NULL AND expires_at>NEW.started_at) THEN
    RAISE EXCEPTION 'this group has an open session' USING ERRCODE='unique_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- p_asked is when the request reached the server, and what is stored bears that time: that is how a later one is told from
-- an earlier one that took longer. p_fields holds venue_label, approximate_label and description; a change names only those
-- that change. Answers {outcome, point}: set | changed | same | removed | none | overtaken.
CREATE OR REPLACE FUNCTION public.circle_meeting_point_decide(p_action text,p_context_type text,p_context_id uuid,p_host uuid,p_asked timestamptz,p_fields jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE p public.circle_meeting_points; said public.circle_meeting_points;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('set','change','remove') OR p_context_type IS NULL OR p_context_id IS NULL OR p_asked IS NULL THEN
    RAISE EXCEPTION 'circle_meeting_point_decide: what is to be done, or where, is missing' USING ERRCODE='invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('circle_meeting_points:'||p_context_type||':'||p_context_id,4479));
  SELECT * INTO p FROM public.circle_meeting_points WHERE context_type=p_context_type AND context_id=p_context_id AND is_active;
  IF p.id IS NULL AND p_action<>'set' THEN RETURN jsonb_build_object('outcome','none'); END IF;
  IF p_action='change' THEN said := p; END IF;
  IF p_action='set' OR p_fields ? 'venue_label' THEN said.venue_label := p_fields->>'venue_label'; END IF;
  IF p_action='set' OR p_fields ? 'approximate_label' THEN said.approximate_label := p_fields->>'approximate_label'; END IF;
  IF p_action='set' OR p_fields ? 'description' THEN said.description := p_fields->>'description'; END IF;
  IF p_action<>'remove' AND p.id IS NOT NULL AND (p.venue_label,p.approximate_label,p.description) IS NOT DISTINCT FROM (said.venue_label,said.approximate_label,said.description) THEN
    RETURN jsonb_build_object('outcome','same','point',to_jsonb(p));
  END IF;
  IF EXISTS (SELECT FROM public.circle_meeting_points WHERE context_type=p_context_type AND context_id=p_context_id AND updated_at>p_asked) THEN
    RETURN jsonb_build_object('outcome','overtaken','point',CASE WHEN p.id IS NOT NULL THEN to_jsonb(p) END);
  END IF;
  IF p_action='change' THEN
    UPDATE public.circle_meeting_points SET venue_label=said.venue_label,approximate_label=said.approximate_label,description=said.description,updated_at=p_asked WHERE id=p.id RETURNING * INTO p;
    RETURN jsonb_build_object('outcome','changed','point',to_jsonb(p));
  END IF;
  UPDATE public.circle_meeting_points SET is_active=false,updated_at=p_asked WHERE id=p.id;
  IF p_action='remove' THEN RETURN jsonb_build_object('outcome','removed'); END IF;
  INSERT INTO public.circle_meeting_points(context_type,context_id,host_user_id,venue_label,approximate_label,description,is_active,created_at,updated_at)
    VALUES(p_context_type,p_context_id,p_host,said.venue_label,said.approximate_label,said.description,true,p_asked,p_asked) RETURNING * INTO p;
  RETURN jsonb_build_object('outcome','set','point',to_jsonb(p));
END;
$$;
REVOKE ALL ON FUNCTION public.follow_pair_not_blocked(),public.locate_session_alone(),public.circle_meeting_point_decide(text,text,uuid,uuid,timestamptz,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.circle_meeting_point_decide(text,text,uuid,uuid,timestamptz,jsonb) TO service_role;

DO $rows$
DECLARE unfollowed integer; points integer; restrictions integer; ends integer;
BEGIN
  DELETE FROM public.user_follows f USING public.blocks x WHERE (f.follower_id,f.following_id) IN ((x.blocker_id,x.blocked_id),(x.blocked_id,x.blocker_id));
  GET DIAGNOSTICS unfollowed = ROW_COUNT;
  UPDATE public.circle_meeting_points p SET is_active=false,updated_at=now()
    FROM (SELECT id,row_number() OVER (PARTITION BY context_type,context_id ORDER BY created_at DESC,id DESC) AS place FROM public.circle_meeting_points WHERE is_active) d
    WHERE d.id=p.id AND d.place>1;
  GET DIAGNOSTICS points = ROW_COUNT;
  UPDATE public.trust_restrictions r SET lifted_at=now()
    FROM (SELECT id,row_number() OVER (PARTITION BY user_id,restriction_type,reason,expires_at ORDER BY created_at NULLS LAST,id) AS place FROM public.trust_restrictions WHERE lifted_at IS NULL AND source_event_id IS NULL AND reason IS NOT NULL) d
    WHERE d.id=r.id AND d.place>1;
  GET DIAGNOSTICS restrictions = ROW_COUNT;
  UPDATE public.circle_presence p SET expires_at=e.ends FROM (
      SELECT 'trip' AS kind,id,(end_date+interval '1 day 23 hours 59 minutes 59 seconds') AT TIME ZONE 'UTC' AS ends FROM public.trips WHERE isfinite(end_date)
      UNION ALL SELECT 'event',id,ends_at+interval '2 hours' FROM public.events WHERE isfinite(ends_at)) e
    WHERE p.expires_at IS NULL AND p.context_type=e.kind AND p.context_id=e.id AND (p.status IS DISTINCT FROM 'needs_help' OR e.ends>now());
  GET DIAGNOSTICS ends = ROW_COUNT;
  RAISE NOTICE '4479: % follow(s) across a block ended; % second meeting point(s) switched off; % repeated restriction(s) merged; % presence row(s) given an end',unfollowed,points,restrictions,ends;
END
$rows$;
CREATE UNIQUE INDEX IF NOT EXISTS circle_meeting_points_one_active ON public.circle_meeting_points (context_type,context_id) WHERE is_active;
CREATE UNIQUE INDEX IF NOT EXISTS trust_restrictions_one_active ON public.trust_restrictions (user_id,restriction_type,md5(reason),coalesce(expires_at,'infinity'::timestamptz)) WHERE lifted_at IS NULL AND source_event_id IS NULL AND reason IS NOT NULL;
CREATE OR REPLACE TRIGGER user_follows_not_across_block BEFORE INSERT OR UPDATE OF follower_id,following_id ON public.user_follows FOR EACH ROW EXECUTE FUNCTION public.follow_pair_not_blocked();
CREATE OR REPLACE TRIGGER locate_session_alone BEFORE INSERT ON public.locate_friends_sessions FOR EACH ROW EXECUTE FUNCTION public.locate_session_alone();

DO $post$
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND (proname::text,md5(prosrc)) IN
       (('follow_pair_not_blocked','d3bd780026e57b27fbc099a1002f0f42'),('locate_session_alone','dabbe78b05aa992b5ce3e9a169f19310'),('circle_meeting_point_decide','1554ae726f099240e2ae431b7da1fd04')))<>3 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4479): a function was not written as expected';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND (tgrelid,tgname::text,tgfoid) IN
       (('public.user_follows'::regclass,'user_follows_not_across_block','public.follow_pair_not_blocked()'::regprocedure),
        ('public.locate_friends_sessions'::regclass,'locate_session_alone','public.locate_session_alone()'::regprocedure)))<>2 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4479): a follow can be stored across a block, or a group can have two open sessions';
  END IF;
  IF (SELECT count(*) FROM pg_index WHERE indexrelid IN ('public.circle_meeting_points_one_active'::regclass,'public.trust_restrictions_one_active'::regclass) AND indisunique AND indisvalid)<>2 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4479): two meeting points or two equal restrictions can be active';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.pronamespace='public'::regnamespace AND f.proname IN ('follow_pair_not_blocked','locate_session_alone','circle_meeting_point_decide')
         AND g.grantee<>f.proowner AND NOT (f.proname='circle_meeting_point_decide' AND g.grantee='service_role'::regrole)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4479): only the server may decide about a meeting point';
  END IF;
  IF EXISTS (SELECT FROM public.user_follows f JOIN public.blocks x ON (f.follower_id,f.following_id) IN ((x.blocker_id,x.blocked_id),(x.blocked_id,x.blocker_id))) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4479): a follow across a block is left';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
