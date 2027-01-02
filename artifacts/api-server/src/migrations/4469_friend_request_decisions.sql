-- One place decides what happens between two people who ask, answer, block or part: friend requests and friendships.
-- Tested by src/test/db/friendRequestDecisions.db.test.ts.
--
-- Until now the server wrote a request and the friendship in separate steps, and nothing held the pair in between:
--
--   1  Two taps stored two pending requests of one person to the other, and nobody could answer either of them.
--   2  Ending a friendship left its request 'accepted'. The person who had asked could never ask again.
--   3  An accept that stopped between its two writes was 'accepted' without a friendship, and could not be repeated.
--   4  A block that came in between left two people friends across the block.
--   5  Two people who asked each other at the same moment waited for each other.
--   6  A pause was replaced by a shorter one: a decline left one day of the 90 that a report gives.
--
-- From here:
--   friend_request_decide   asks, accepts, declines and withdraws. The request and the friendship are stored together.
--                           `changed` is true for the one call that made the difference: only that one tells the other
--                           person. A repeated call changes nothing. The pause after a decline is stored with it; a
--                           decline stands without it (`paused` is false then), as it always has. `at` is the moment
--                           of a change: a notice from after it is about this change, one from before it is not.
--   friend_pair_blocked     a new block ends the friendship and the requests of the two, in the transaction of the block.
--   friend_pair_joined      no friendship is stored while a block stands, whoever wants to store it: the server from before
--                           this file writes it by itself, after the request, and a block fits in between. It also stores
--                           the two in one order, the one in which every reader looks for them.
--   friend_pair_parted      the end of a friendship ends the requests of the two, whoever ends it: the one it came from, and
--                           an older one of the other person that was refused or withdrawn. Both can ask again.
--   interaction_pause_kept  a pause that is in force is never replaced by one that ends sooner, whoever writes it: a
--                           decline, a report, a block, an invitation. One that has run out is. An end that is not in the
--                           future ends the pause, and a pause can be deleted: both are done on purpose.
-- The first three take one lock for the pair (4469) before they look, so each sees what the other did. After it rows are
-- taken in one order: the friendship, then the requests.
--
-- A request in one direction is one row (friend_requests_one_per_direction). An ended friendship is 'cancelled' with the
-- time of the answer still in responded_at, before updated_at. That is how asking again after it is told from asking again
-- after a withdrawal: it is a new question, with a new date.
--
-- Rows that are there:
--   across a block      the friendship and the requests go, as every block has always promised.
--   the wrong way round  a friendship that names the two in the other order is turned round: neither the end of a friendship
--                       nor a profile found it. Beside one the right way round it goes, and leaves it the earlier date.
--   more than one       the one that was changed last stays; with a friendship, its accepted one. The others say the same
--                       or less: the same person asking the same other. How many went is told.
--   friends, pending    the question is answered: accepted.
--   accepted, no friendship   cancelled. It is what ending a friendship left every time, and what a stopped accept left
--                       now and then. No row says which, and nobody may be made the friend of somebody who left them: a
--                       friend sees a private profile. Whoever lost an accept can ask again with one tap. What the other
--                       person had asked before that accept is over with it.
-- Nobody becomes a friend by this file. Two people who are waiting for each other become friends when one of them asks or
-- answers again.
--
-- The server that is running keeps working: its double tap gets an error for the second one, and so does an accept that a
-- block has overtaken; everything else as before. Apply this before the server that calls friend_request_decide.
-- Safe to run again. RUN IT ONCE MORE when that server has replaced the old one: until then the old one can still leave an
-- accepted request without a friendship, and a request across a block that came in while it was asking.
-- Rollback: db/rollback/2026-12-28-4469-friend-request-decisions-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE
  known record;
  found text;
BEGIN
  IF to_regclass('public.friend_requests') IS NULL OR to_regclass('public.user_friendships') IS NULL OR to_regclass('public.blocks') IS NULL
     OR to_regclass('public.user_interaction_cooldowns') IS NULL
     OR (SELECT count(*) FROM pg_attribute WHERE attrelid=to_regclass('public.friend_requests') AND attname IN ('responded_at','updated_at') AND NOT attisdropped)<>2
     OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.user_interaction_cooldowns') AND attname='expires_at' AND NOT attisdropped)
     OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.user_friendships') AND attname='accepted_request_id' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4469): the tables of friend requests, friendships, blocks or pauses are not as this file needs them';
  END IF;
  -- Nothing is replaced that is not the text of this file.
  FOR known IN SELECT * FROM (VALUES
      ('friend_request_decide','382edc5f9fe537a9276b71778b11745e'),('friend_pair_blocked','a9c830e5eed16f3f987c99b447ac92a5'),('friend_pair_joined','8d65400e9dd24983c43f38c0dd579523'),('friend_pair_parted','0d9b57310b89f6c2005114184244b598'),('interaction_pause_kept','9f037bd6fc89b552730352712dec3201')) v(name,body) LOOP
    SELECT string_agg(md5(prosrc),',') INTO found FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=known.name;
    IF found<>known.body THEN RAISE EXCEPTION 'PRECONDITION FAILED (4469): % is not a text this file knows (found %)',known.name,found; END IF;
  END LOOP;
  SELECT string_agg(tgname||' on '||tgrelid::regclass,', ') INTO found FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('friend_pair_blocked','friend_pair_joined','friend_pair_parted','interaction_pause_kept')
    AND (tgrelid,tgname::text,tgfoid) NOT IN (
      ('public.blocks'::regclass,'friend_pair_blocked',coalesce(to_regprocedure('public.friend_pair_blocked()')::oid,0)),
      ('public.user_friendships'::regclass,'friend_pair_joined',coalesce(to_regprocedure('public.friend_pair_joined()')::oid,0)),
      ('public.user_friendships'::regclass,'friend_pair_parted',coalesce(to_regprocedure('public.friend_pair_parted()')::oid,0)),
      ('public.user_interaction_cooldowns'::regclass,'interaction_pause_kept',coalesce(to_regprocedure('public.interaction_pause_kept()')::oid,0)));
  IF found IS NOT NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4469): another trigger has a name of this file (%)',found; END IF;
  IF to_regclass('public.friend_requests_one_per_direction') IS NOT NULL AND pg_get_indexdef(to_regclass('public.friend_requests_one_per_direction'))
     <>'CREATE UNIQUE INDEX friend_requests_one_per_direction ON public.friend_requests USING btree (requester_id, recipient_id)' THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4469): another index has the name of this file';
  END IF;
END
$guard$;
-- In the order in which a block and a decline take them.
LOCK TABLE public.blocks,public.user_friendships,public.friend_requests,public.user_interaction_cooldowns IN SHARE ROW EXCLUSIVE MODE;

-- p_seen_*: the sender's own request as the server read it before it asked whether they may ask (null: there was none). A
-- closed request that changed since then was answered or withdrawn meanwhile, and that stands.
--   result   pending | friends | declined | cancelled | answered (it is closed already, see `status`) | blocked | paused | not_found
--   how      for a `pending` that was changed: created | again (after a decline or a withdrawal) | anew (after a friendship)
CREATE OR REPLACE FUNCTION public.friend_request_decide(p_actor uuid,p_other uuid,p_action text,p_request uuid DEFAULT NULL,
  p_seen_status text DEFAULT NULL,p_seen_at timestamptz DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  a uuid := least(p_actor,p_other); b uuid := greatest(p_actor,p_other);
  mine public.friend_requests; theirs public.friend_requests; r public.friend_requests;
  friends boolean; paused boolean := true; how text; moment timestamptz;
BEGIN
  IF p_actor IS NULL OR p_other IS NULL OR p_actor=p_other OR p_action IS NULL OR p_action NOT IN ('ask','accept','decline','cancel') THEN
    RAISE EXCEPTION 'friend_request_decide: two people and one of ask, accept, decline, cancel' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(a::text||b::text,4469));
  moment := clock_timestamp();
  IF EXISTS (SELECT FROM public.blocks WHERE (blocker_id,blocked_id) IN ((a,b),(b,a))) THEN RETURN jsonb_build_object('result','blocked','changed',false); END IF;
  PERFORM 1 FROM public.user_friendships WHERE user_a=a AND user_b=b FOR UPDATE;
  SELECT * INTO mine FROM public.friend_requests WHERE requester_id=p_actor AND recipient_id=p_other FOR UPDATE;
  SELECT * INTO theirs FROM public.friend_requests WHERE requester_id=p_other AND recipient_id=p_actor FOR UPDATE;
  -- Read last: the end of a friendship takes no lock for the pair, and may just have been waited for.
  friends := EXISTS (SELECT FROM public.user_friendships WHERE user_a=a AND user_b=b);

  IF p_action='ask' THEN
    IF friends THEN RETURN jsonb_build_object('result','friends','request',coalesce(mine.id,theirs.id),'changed',false); END IF;
    IF theirs.status='pending' THEN r := theirs; -- both ask: that is the answer
    ELSIF mine.status='pending' THEN RETURN jsonb_build_object('result','pending','request',mine.id,'changed',false);
    ELSIF mine.id IS NOT NULL AND (mine.status,mine.updated_at) IS DISTINCT FROM (p_seen_status,p_seen_at) THEN
      RETURN jsonb_build_object('result','answered','request',mine.id,'status',mine.status,'changed',false);
    ELSIF EXISTS (SELECT FROM public.user_interaction_cooldowns WHERE user_id=p_actor AND target_user_id=p_other AND cooldown_type='friend_request'
        AND (expires_at IS NULL OR expires_at>moment)) THEN
      RETURN jsonb_build_object('result','paused','changed',false);
    ELSIF mine.id IS NULL THEN
      INSERT INTO public.friend_requests(requester_id,recipient_id,status,created_at) VALUES(p_actor,p_other,'pending',moment) RETURNING * INTO mine;
      RETURN jsonb_build_object('result','pending','request',mine.id,'how','created','changed',true,'at',moment);
    ELSE
      how := CASE WHEN mine.status='accepted' OR (mine.status='cancelled' AND mine.responded_at<mine.updated_at) THEN 'anew' ELSE 'again' END;
      UPDATE public.friend_requests SET status='pending',responded_at=NULL,updated_at=moment,created_at=CASE how WHEN 'anew' THEN moment ELSE created_at END WHERE id=mine.id;
      RETURN jsonb_build_object('result','pending','request',mine.id,'how',how,'changed',true,'at',moment);
    END IF;
  ELSE
    IF p_action='cancel' THEN r := mine; ELSE r := theirs; END IF;
    IF r.id IS NULL OR r.id IS DISTINCT FROM p_request THEN RETURN jsonb_build_object('result','not_found','changed',false); END IF;
    IF r.status IS DISTINCT FROM 'pending' THEN RETURN jsonb_build_object('result','answered','request',r.id,'status',r.status,'changed',false); END IF;
  END IF;

  IF p_action='cancel' THEN
    UPDATE public.friend_requests SET status='cancelled',responded_at=moment,updated_at=moment WHERE id=r.id;
    RETURN jsonb_build_object('result','cancelled','request',r.id,'changed',true);
  ELSIF p_action='decline' THEN
    UPDATE public.friend_requests SET status='declined',responded_at=moment,updated_at=moment WHERE id=r.id;
    BEGIN -- who was declined waits a day, or longer where a longer pause is in force; the decline does not depend on it
      INSERT INTO public.user_interaction_cooldowns(user_id,target_user_id,cooldown_type,expires_at) VALUES(p_other,p_actor,'friend_request',moment+interval '24 hours')
        ON CONFLICT (user_id,target_user_id,cooldown_type) DO UPDATE SET expires_at=excluded.expires_at;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'friend_request_decide: declined without the pause after it: %',SQLERRM;
      paused := false;
    END;
    RETURN jsonb_build_object('result','declined','request',r.id,'paused',paused,'changed',true);
  END IF;
  -- Accepted, by its recipient or because both ask. What the two had open is answered with it.
  INSERT INTO public.user_friendships(user_a,user_b,accepted_request_id,created_at) VALUES(a,b,r.id,moment) ON CONFLICT (user_a,user_b) DO NOTHING;
  UPDATE public.friend_requests SET status='accepted',responded_at=moment,updated_at=moment
    WHERE (requester_id,recipient_id) IN ((a,b),(b,a)) AND status='pending';
  RETURN jsonb_build_object('result','friends','request',r.id,'changed',NOT friends,'at',moment);
END $$;
REVOKE ALL ON FUNCTION public.friend_request_decide(uuid,uuid,text,uuid,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.friend_request_decide(uuid,uuid,text,uuid,text,timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.friend_pair_blocked() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(least(NEW.blocker_id,NEW.blocked_id)::text||greatest(NEW.blocker_id,NEW.blocked_id)::text,4469));
  DELETE FROM public.user_friendships WHERE user_a=least(NEW.blocker_id,NEW.blocked_id) AND user_b=greatest(NEW.blocker_id,NEW.blocked_id);
  DELETE FROM public.friend_requests WHERE (requester_id,recipient_id) IN ((NEW.blocker_id,NEW.blocked_id),(NEW.blocked_id,NEW.blocker_id));
  RETURN NULL;
END $$;
-- The words do not say why: the server from before this file could pass them on.
CREATE OR REPLACE FUNCTION public.friend_pair_joined() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE a uuid := least(NEW.user_a,NEW.user_b); b uuid := greatest(NEW.user_a,NEW.user_b);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(a::text||b::text,4469));
  IF EXISTS (SELECT FROM public.blocks WHERE (blocker_id,blocked_id) IN ((a,b),(b,a))) THEN
    RAISE EXCEPTION 'friend_pair_joined: this friendship cannot be stored' USING ERRCODE='23514';
  END IF;
  NEW.user_a := a; NEW.user_b := b;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION public.friend_pair_parted() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.friend_requests SET status='cancelled',responded_at=coalesce(responded_at,created_at,'epoch'),updated_at=clock_timestamp()
    WHERE (requester_id,recipient_id) IN ((OLD.user_a,OLD.user_b),(OLD.user_b,OLD.user_a));
  RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION public.interaction_pause_kept() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.expires_at>clock_timestamp() AND (OLD.expires_at IS NULL OR OLD.expires_at>NEW.expires_at) THEN NEW.expires_at := OLD.expires_at; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.friend_pair_blocked(),public.friend_pair_joined(),public.friend_pair_parted(),public.interaction_pause_kept() FROM PUBLIC,anon,authenticated,service_role;

DO $rows$
DECLARE parted integer; refused integer; turned integer; repeated integer; settled integer; ended integer;
BEGIN
  DELETE FROM public.user_friendships f USING public.blocks x WHERE (f.user_a,f.user_b) IN ((x.blocker_id,x.blocked_id),(x.blocked_id,x.blocker_id));
  GET DIAGNOSTICS parted = ROW_COUNT;
  DELETE FROM public.friend_requests r USING public.blocks x WHERE (r.requester_id,r.recipient_id) IN ((x.blocker_id,x.blocked_id),(x.blocked_id,x.blocker_id));
  GET DIAGNOSTICS refused = ROW_COUNT;
  SELECT count(*) INTO turned FROM public.user_friendships WHERE user_a>user_b;
  UPDATE public.user_friendships f SET created_at=least(f.created_at,o.created_at),accepted_request_id=coalesce(f.accepted_request_id,o.accepted_request_id)
    FROM public.user_friendships o WHERE f.user_a<f.user_b AND o.user_a=f.user_b AND o.user_b=f.user_a;
  DELETE FROM public.user_friendships o USING public.user_friendships f WHERE f.user_a<f.user_b AND o.user_a=f.user_b AND o.user_b=f.user_a;
  UPDATE public.user_friendships SET user_a=user_b,user_b=user_a WHERE user_a>user_b;
  WITH ranked AS (
    SELECT r.id,r.requester_id,r.recipient_id,row_number() OVER (PARTITION BY r.requester_id,r.recipient_id
      ORDER BY (f.user_a IS NOT NULL AND r.status='accepted') DESC,(f.user_a IS NOT NULL AND f.accepted_request_id IS NOT DISTINCT FROM r.id) DESC,
        coalesce(r.updated_at,r.responded_at,r.created_at) DESC NULLS LAST,r.created_at DESC NULLS LAST,r.id) AS place
    FROM public.friend_requests r LEFT JOIN public.user_friendships f ON f.user_a=least(r.requester_id,r.recipient_id) AND f.user_b=greatest(r.requester_id,r.recipient_id)
  ), gone AS (
    DELETE FROM public.friend_requests r USING ranked d WHERE d.id=r.id AND d.place>1 RETURNING r.id,r.requester_id,r.recipient_id
  ), named AS (
    UPDATE public.user_friendships f SET accepted_request_id=k.id FROM gone g JOIN ranked k USING (requester_id,recipient_id) WHERE k.place=1 AND f.accepted_request_id=g.id
  )
  SELECT count(*) INTO repeated FROM gone;
  UPDATE public.friend_requests r SET status='accepted',responded_at=coalesce(f.created_at,now()),updated_at=now() FROM public.user_friendships f
    WHERE r.status='pending' AND f.user_a=least(r.requester_id,r.recipient_id) AND f.user_b=greatest(r.requester_id,r.recipient_id);
  GET DIAGNOSTICS settled = ROW_COUNT;
  WITH closed AS (
    UPDATE public.friend_requests r SET status='cancelled',responded_at=coalesce(r.responded_at,r.updated_at,r.created_at,'epoch'),updated_at=clock_timestamp()
      WHERE r.status='accepted' AND NOT EXISTS (SELECT FROM public.user_friendships f WHERE f.user_a=least(r.requester_id,r.recipient_id) AND f.user_b=greatest(r.requester_id,r.recipient_id))
      RETURNING r.requester_id,r.recipient_id,r.responded_at
  ), older AS (
    UPDATE public.friend_requests o SET status='cancelled',responded_at=coalesce(o.responded_at,o.updated_at,o.created_at,'epoch'),updated_at=clock_timestamp() FROM closed c
      WHERE o.requester_id=c.recipient_id AND o.recipient_id=c.requester_id AND o.status IN ('declined','cancelled') AND coalesce(o.updated_at,o.responded_at,o.created_at,'epoch')<c.responded_at
  )
  SELECT count(*) INTO ended FROM closed;
  RAISE NOTICE '4469: across a block % friendship(s) and % request(s) ended; % friendship(s) turned round; % repeated request(s) merged; % answered by a friendship; % accepted without one closed',
    parted,refused,turned,repeated,settled,ended;
END
$rows$;
CREATE UNIQUE INDEX IF NOT EXISTS friend_requests_one_per_direction ON public.friend_requests (requester_id,recipient_id);
CREATE OR REPLACE TRIGGER friend_pair_blocked AFTER INSERT OR UPDATE OF blocker_id,blocked_id ON public.blocks FOR EACH ROW EXECUTE FUNCTION public.friend_pair_blocked();
CREATE OR REPLACE TRIGGER friend_pair_joined BEFORE INSERT OR UPDATE OF user_a,user_b ON public.user_friendships FOR EACH ROW EXECUTE FUNCTION public.friend_pair_joined();
CREATE OR REPLACE TRIGGER friend_pair_parted AFTER DELETE ON public.user_friendships FOR EACH ROW EXECUTE FUNCTION public.friend_pair_parted();
CREATE OR REPLACE TRIGGER interaction_pause_kept BEFORE UPDATE OF expires_at ON public.user_interaction_cooldowns FOR EACH ROW EXECUTE FUNCTION public.interaction_pause_kept();

DO $post$
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND (proname::text,md5(prosrc)) IN
       (('friend_request_decide','382edc5f9fe537a9276b71778b11745e'),('friend_pair_blocked','a9c830e5eed16f3f987c99b447ac92a5'),('friend_pair_joined','8d65400e9dd24983c43f38c0dd579523'),('friend_pair_parted','0d9b57310b89f6c2005114184244b598'),('interaction_pause_kept','9f037bd6fc89b552730352712dec3201')))<>5 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4469): a function was not written as expected';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND (tgrelid,tgname::text,tgfoid) IN
       (('public.blocks'::regclass,'friend_pair_blocked','public.friend_pair_blocked()'::regprocedure),
        ('public.user_friendships'::regclass,'friend_pair_joined','public.friend_pair_joined()'::regprocedure),
        ('public.user_friendships'::regclass,'friend_pair_parted','public.friend_pair_parted()'::regprocedure),
        ('public.user_interaction_cooldowns'::regclass,'interaction_pause_kept','public.interaction_pause_kept()'::regprocedure)))<>4 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4469): a block does not reach the friendships, the end of one does not reach the requests, or a pause can be shortened';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_index WHERE indexrelid='public.friend_requests_one_per_direction'::regclass AND indisunique AND indisvalid) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4469): one direction can hold more than one request';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.pronamespace='public'::regnamespace AND f.proname IN ('friend_request_decide','friend_pair_blocked','friend_pair_joined','friend_pair_parted','interaction_pause_kept')
         AND g.grantee<>f.proowner AND NOT (f.proname='friend_request_decide' AND g.grantee='service_role'::regrole)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4469): only the server may decide about a friend request';
  END IF;
  IF EXISTS (SELECT FROM public.user_friendships WHERE user_a>user_b)
     OR EXISTS (SELECT FROM public.user_friendships f JOIN public.blocks x ON f.user_a=least(x.blocker_id,x.blocked_id) AND f.user_b=greatest(x.blocker_id,x.blocked_id))
     OR EXISTS (SELECT FROM public.friend_requests r WHERE r.status='accepted' AND NOT EXISTS (SELECT FROM public.user_friendships f
       WHERE f.user_a=least(r.requester_id,r.recipient_id) AND f.user_b=greatest(r.requester_id,r.recipient_id))) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4469): a friendship across a block or the wrong way round, or an accepted request without a friendship, is left';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
