-- Two decisions that came too late were still carried out, and uses of a shared link were lost. Tested by src/test/db/lateAnswersMigrations.db.test.ts and
-- src/test/db/lateAnswers.http.db.test.ts. Applied nowhere.
--
-- 1  Meetups. The server confirmed a time with three separate writes. A meetup cancelled in between came back as
--    confirmed, and two people who confirmed two times at once left both marked. confirm_meetup_time locks the meetup,
--    looks again and does all of it at once. It answers in a word:
--      confirmed         it did
--      already           this time was confirmed before: nothing was written, and nobody has to be told again
--      cancelled, changed, option_not_found, not_found     nothing was written
--    An index allows one confirmed time for each meetup, whoever writes it.
--
-- 2  Trip invite links. claim_invite_link_slot_for_user looked only at the number of uses, so somebody could still join
--    after the organizer had revoked the link, or after it had run out. It now answers 'limit_reached' for such a link,
--    also to somebody who has claimed a place before. An older server refuses on that word; a new one would let them in.
--    A link that ends between the claim and the new row on trip_members is refused by a trigger on that row.
--
-- 3  Share links of an event. The server read the number of uses and wrote it back one higher, so uses at the same time
--    counted as one and a link for one use worked more often. count_event_share_link_use counts in one statement and
--    answers counted, used_up or not_found. Whether the link has run out is asked by the server before.
--
-- Rows: a meetup with several confirmed times keeps the one it starts at, and without such a one the newest. The others
-- stay as proposed times, with their votes. No other row changes: people who joined by a link stay on the trip.
-- The earlier server works on with it: it confirms and joins as before, and one of two confirmations at once now fails.
-- Safe to run again. Rollback: db/rollback/2026-12-28-4470-meetup-confirm-and-invite-link-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE known record; installed text;
BEGIN
  -- Nothing is replaced that is not the text this file was written for.
  FOR known IN SELECT * FROM (VALUES
      ('public.claim_invite_link_slot_for_user(uuid,uuid)',true,ARRAY['f3c519e06bdce483985c4335527c4aa4','d0fd8f01b1f51df3fc69d6b22601b5ec']),
      ('public.confirm_meetup_time(uuid,uuid,timestamptz,timestamptz)',false,ARRAY['e2fd1476a16ad62e57022e7834536074']),
      ('public.count_event_share_link_use(uuid)',false,ARRAY['f3c2a0ca95104c3f215969c2e2872fc8']),
      ('public.trip_members_link_still_open()',false,ARRAY['645467639b53991a2cd1506816fe778c'])) v(name,required,texts) LOOP
    SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure(known.name);
    IF installed IS NULL AND NOT known.required THEN CONTINUE; END IF;
    IF installed IS NULL OR installed<>ALL(known.texts) THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4470): % is not a text this file knows (found %)',known.name,coalesce(installed,'none');
    END IF;
  END LOOP;
END
$guard$;

-- ── 1. One confirmed time for each meetup ────────────────────────────────────
LOCK TABLE public.meetup_time_options IN SHARE ROW EXCLUSIVE MODE;
DO $rows$
DECLARE cleared integer;
BEGIN
  WITH ranked AS (
    SELECT o.id,row_number() OVER (PARTITION BY o.meetup_id ORDER BY
        -- The start that the server stores for a proposed time (routes/meetups.ts): its hour, or the hour of its part of the day.
        coalesce(m.starts_at=(o.proposed_date+coalesce(date_trunc('minute',o.proposed_time)::time,
          CASE o.time_block WHEN 'morning' THEN time '09:00' WHEN 'afternoon' THEN time '13:00' WHEN 'late' THEN time '22:00' ELSE time '18:00' END)) AT TIME ZONE 'UTC',false) DESC,
        o.created_at DESC,o.id) AS place
      FROM public.meetup_time_options o JOIN public.meetups m ON m.id=o.meetup_id WHERE o.confirmed)
  UPDATE public.meetup_time_options o SET confirmed=false FROM ranked r WHERE r.id=o.id AND r.place>1;
  GET DIAGNOSTICS cleared=ROW_COUNT;
  RAISE NOTICE '4470: % second confirmed time(s) are proposed times again',cleared;
END
$rows$;
CREATE UNIQUE INDEX IF NOT EXISTS meetup_time_options_one_confirmed ON public.meetup_time_options(meetup_id) WHERE confirmed;

-- p_seen is meetups.updated_at as the caller read it: whoever decided on an older state is told so.
CREATE OR REPLACE FUNCTION public.confirm_meetup_time(p_meetup_id uuid,p_option_id uuid,p_starts_at timestamptz,p_seen timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE m public.meetups; chosen boolean;
BEGIN
  SELECT * INTO m FROM public.meetups WHERE id=p_meetup_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','not_found'); END IF;
  IF m.status='cancelled' THEN RETURN jsonb_build_object('outcome','cancelled'); END IF;
  SELECT o.confirmed INTO chosen FROM public.meetup_time_options o WHERE o.id=p_option_id AND o.meetup_id=p_meetup_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','option_not_found'); END IF;
  IF chosen AND m.status='confirmed' AND m.starts_at=p_starts_at THEN
    RETURN jsonb_build_object('outcome','already','meetup',to_jsonb(m)); END IF;
  IF m.updated_at IS DISTINCT FROM p_seen THEN RETURN jsonb_build_object('outcome','changed'); END IF;
  UPDATE public.meetup_time_options SET confirmed=false WHERE meetup_id=p_meetup_id AND confirmed AND id<>p_option_id;
  UPDATE public.meetup_time_options SET confirmed=true WHERE id=p_option_id;
  UPDATE public.meetups SET starts_at=p_starts_at,status='confirmed',updated_at=clock_timestamp() WHERE id=p_meetup_id RETURNING * INTO m;
  RETURN jsonb_build_object('outcome','confirmed','meetup',to_jsonb(m));
END;
$$;
REVOKE ALL ON FUNCTION public.confirm_meetup_time(uuid,uuid,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_meetup_time(uuid,uuid,timestamptz,timestamptz) TO service_role;

-- ── 2. A link that has ended lets nobody in ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.claim_invite_link_slot_for_user(
  p_link_id uuid,
  p_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_trip_id       uuid;
  v_max_members   integer;
  v_member_count  bigint;
  v_updated_count integer;
BEGIN
  -- 4470. The link is locked first and read with the clock after that, so a
  -- revocation is either seen here or waits until this claim is over.
  PERFORM 1 FROM trip_invite_links WHERE id = p_link_id FOR NO KEY UPDATE;
  IF NOT EXISTS (
    SELECT 1 FROM trip_invite_links
    WHERE id = p_link_id AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > clock_timestamp())
  ) THEN
    RETURN 'limit_reached';
  END IF;

  -- If an attempt row already exists this user previously claimed a slot that
  -- was never cleaned up (partial failure).  Signal the caller to retry the
  -- member insert without consuming another slot.
  IF EXISTS (
    SELECT 1 FROM trip_invite_link_attempts
    WHERE link_id = p_link_id AND user_id = p_user_id
  ) THEN
    RETURN 'already_attempted';
  END IF;

  -- Fast-path: if the trip already has max_members accepted members, skip the
  -- slot claim and INSERT attempt entirely.  This is a point-in-time read
  -- inside this transaction — it is an optimisation, not the atomic guard.
  -- The BEFORE INSERT trigger on trip_members is the authoritative gate.
  SELECT l.trip_id, t.max_members
  INTO   v_trip_id, v_max_members
  FROM   trip_invite_links l
  JOIN   trips t ON t.id = l.trip_id
  WHERE  l.id = p_link_id;

  IF NOT FOUND THEN
    -- Link deleted between handler's SELECT and here; treat as no slot.
    RETURN 'limit_reached';
  END IF;

  IF v_max_members IS NOT NULL THEN
    SELECT COUNT(*) INTO v_member_count
    FROM   trip_members
    WHERE  trip_id = v_trip_id
      AND  status  = 'accepted';

    IF v_member_count >= v_max_members THEN
      RETURN 'trip_full';
    END IF;
  END IF;

  -- Atomically increment use_count, gated on max_uses.
  UPDATE trip_invite_links
  SET    use_count = use_count + 1
  WHERE  id = p_link_id
    AND  (max_uses IS NULL OR use_count < max_uses);

  GET DIAGNOSTICS v_updated_count = ROW_COUNT;

  IF v_updated_count = 0 THEN
    RETURN 'limit_reached';
  END IF;

  -- Record the claim so a retry can detect the partial-failure state.
  INSERT INTO trip_invite_link_attempts (link_id, user_id)
  VALUES (p_link_id, p_user_id)
  ON CONFLICT DO NOTHING;

  RETURN 'claimed';
END;
$$;
REVOKE ALL ON FUNCTION public.claim_invite_link_slot_for_user(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_invite_link_slot_for_user(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.trip_members_link_still_open()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM 1 FROM public.trip_invite_links WHERE id=NEW.invite_link_id FOR SHARE;
  IF EXISTS (SELECT FROM public.trip_invite_links WHERE id=NEW.invite_link_id AND (revoked_at IS NOT NULL OR expires_at<=clock_timestamp())) THEN
    RAISE EXCEPTION 'invite_link_closed' USING ERRCODE='P0001',DETAIL='the invite link was revoked or has run out';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.trip_members_link_still_open() FROM PUBLIC,anon,authenticated;
-- The name comes after trip_members_max_members_guard: that one locks the trip, this one then the link.
DROP TRIGGER IF EXISTS trip_members_open_link_guard ON public.trip_members;
CREATE TRIGGER trip_members_open_link_guard BEFORE INSERT ON public.trip_members FOR EACH ROW
  WHEN (NEW.invite_link_id IS NOT NULL AND NEW.status='accepted') EXECUTE FUNCTION public.trip_members_link_still_open();

-- ── 3. Every use of a share link is counted ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.count_event_share_link_use(p_link_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE link public.event_share_links;
BEGIN
  UPDATE public.event_share_links SET use_count=use_count+1 WHERE id=p_link_id AND (max_uses IS NULL OR use_count<max_uses);
  IF FOUND THEN RETURN 'counted'; END IF;
  SELECT * INTO link FROM public.event_share_links WHERE id=p_link_id;
  RETURN CASE WHEN link.id IS NULL THEN 'not_found' ELSE 'used_up' END;
END;
$$;
REVOKE ALL ON FUNCTION public.count_event_share_link_use(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.count_event_share_link_use(uuid) TO service_role;

DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.claim_invite_link_slot_for_user(uuid,uuid)'::regprocedure)<>'d0fd8f01b1f51df3fc69d6b22601b5ec'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.confirm_meetup_time(uuid,uuid,timestamptz,timestamptz)'::regprocedure)<>'e2fd1476a16ad62e57022e7834536074'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.trip_members_link_still_open()'::regprocedure)<>'645467639b53991a2cd1506816fe778c'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.count_event_share_link_use(uuid)'::regprocedure)<>'f3c2a0ca95104c3f215969c2e2872fc8' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4470): a function was not written as expected';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('public.meetup_time_options_one_confirmed') AND indisunique AND indisvalid
       AND indrelid='public.meetup_time_options'::regclass AND pg_get_expr(indpred,indrelid)='confirmed' AND pg_get_indexdef(indexrelid,1,true)='meetup_id') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4470): meetup_time_options_one_confirmed is another index';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.trip_members'::regclass AND tgname='trip_members_open_link_guard' AND tgenabled='O') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4470): the guard on trip_members is not there';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.pronamespace='public'::regnamespace AND f.proname IN ('confirm_meetup_time','claim_invite_link_slot_for_user','trip_members_link_still_open','count_event_share_link_use')
         AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4470): only the server may run these functions';
  END IF;
END
$post$;
COMMIT;
