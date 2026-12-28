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
-- 4  Approvals of an event. The server looked whether an approved guest had left since, and stored the seat afterwards.
--    Somebody who left in between was put back. seat_approved_guest looks and stores in one step and records what the
--    approval gave. It answers seated, present (they have the seat already) or ended (they left, answered otherwise or
--    were removed after the approval, and nothing was written). queue_approved_guest does the same for the queue of a full
--    event: queued, waiting (they are in it already), present or ended. The leaving itself was two steps as well, first the
--    place and then its record, and an approval in between saw neither. leave_event does both at once under the same lock.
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
      ('public.approved_place_ended(uuid,uuid,timestamptz)',false,ARRAY['d51375de7360f7435a3991f6e81c5dd3']),
      ('public.leave_event(uuid,uuid,boolean)',false,ARRAY['485dd5fc19d538eb5ff94e2f11bcec4a']),
      ('public.queue_approved_guest(uuid,uuid,timestamptz,uuid)',false,ARRAY['22257c876e49055e00e7460c4812d931']),
      ('public.seat_approved_guest(uuid,uuid,timestamptz,uuid)',false,ARRAY['12cc7ce5dd2aa6ce8eda1ebb525c8c45']),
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

-- ── 4. An approval gives a guest a place once, and not after they have left ──
-- p_approved_at is event_join_requests.reviewed_at. The event is locked first, as event_guard_seat does it. An answer
-- that is stored meanwhile without that lock ("can't go") is newer than the approval and stays.

-- Whether the place that this approval gave, or any place since, is over. Both are in the activity log.
CREATE OR REPLACE FUNCTION public.approved_place_ended(p_event_id uuid,p_user_id uuid,p_approved_at timestamptz)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (SELECT FROM public.event_activity_log l WHERE l.event_id=p_event_id AND CASE
    WHEN l.action IN ('left','left_waitlist') THEN l.actor_id=p_user_id AND l.created_at>=p_approved_at
    WHEN l.action IN ('attendee_removed','user_blocked') THEN l.metadata->>'targetUserId'=p_user_id::text AND l.created_at>=p_approved_at
    WHEN l.action='join_request_approved' THEN l.metadata->>'targetUserId'=p_user_id::text AND l.metadata->>'outcome' IS DISTINCT FROM 'pending_capacity'
      AND (l.created_at>=p_approved_at OR (l.metadata->>'approvedAt')::timestamptz=p_approved_at)
    ELSE false END)
$$;
REVOKE ALL ON FUNCTION public.approved_place_ended(uuid,uuid,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.approved_place_ended(uuid,uuid,timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.seat_approved_guest(p_event_id uuid,p_user_id uuid,p_approved_at timestamptz,p_actor_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE seat public.event_rsvps; outcome text := 'seated';
BEGIN
  PERFORM 1 FROM public.events WHERE id=p_event_id FOR NO KEY UPDATE;
  SELECT * INTO seat FROM public.event_rsvps WHERE event_id=p_event_id AND user_id=p_user_id FOR UPDATE;
  IF seat.status='going' THEN outcome := 'present';
  ELSE
    -- Whoever still waits in the queue has lost nothing.
    IF NOT EXISTS (SELECT FROM public.event_waitlist WHERE event_id=p_event_id AND user_id=p_user_id)
       AND public.approved_place_ended(p_event_id,p_user_id,p_approved_at) THEN
      RETURN 'ended';
    END IF;
    INSERT INTO public.event_rsvps AS r(event_id,user_id,status,updated_at) VALUES(p_event_id,p_user_id,'going',clock_timestamp())
      ON CONFLICT (event_id,user_id) DO UPDATE SET status='going',updated_at=EXCLUDED.updated_at WHERE r.updated_at<p_approved_at;
    IF NOT FOUND THEN RETURN 'ended'; END IF;
  END IF;
  IF NOT EXISTS (SELECT FROM public.event_activity_log l WHERE l.event_id=p_event_id AND CASE WHEN l.action='join_request_approved'
       THEN l.metadata->>'targetUserId'=p_user_id::text AND l.metadata->>'outcome'='going' AND (l.metadata->>'approvedAt')::timestamptz=p_approved_at ELSE false END) THEN
    INSERT INTO public.event_activity_log(event_id,actor_id,action,metadata)
      VALUES(p_event_id,p_actor_id,'join_request_approved',jsonb_build_object('targetUserId',p_user_id,'outcome','going','approvedAt',p_approved_at));
  END IF;
  RETURN outcome;
END;
$$;
REVOKE ALL ON FUNCTION public.seat_approved_guest(uuid,uuid,timestamptz,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.seat_approved_guest(uuid,uuid,timestamptz,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.queue_approved_guest(p_event_id uuid,p_user_id uuid,p_approved_at timestamptz,p_actor_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE seat public.event_rsvps; outcome text := 'waiting';
BEGIN
  PERFORM 1 FROM public.events WHERE id=p_event_id FOR NO KEY UPDATE;
  SELECT * INTO seat FROM public.event_rsvps WHERE event_id=p_event_id AND user_id=p_user_id FOR UPDATE;
  IF seat.status='going' THEN RETURN 'present'; END IF;
  WHILE NOT EXISTS (SELECT FROM public.event_waitlist WHERE event_id=p_event_id AND user_id=p_user_id) LOOP
    IF seat.updated_at>=p_approved_at OR public.approved_place_ended(p_event_id,p_user_id,p_approved_at) THEN RETURN 'ended'; END IF;
    -- Whoever joins the queue alone does not lock the event. When they take this position meanwhile, look again.
    INSERT INTO public.event_waitlist(event_id,user_id,position)
      SELECT p_event_id,p_user_id,coalesce(max(w.position),0)+1 FROM public.event_waitlist w WHERE w.event_id=p_event_id
      ON CONFLICT DO NOTHING;
    IF FOUND THEN outcome := 'queued'; END IF;
  END LOOP;
  IF NOT EXISTS (SELECT FROM public.event_activity_log l WHERE l.event_id=p_event_id AND CASE WHEN l.action='join_request_approved'
       THEN l.metadata->>'targetUserId'=p_user_id::text AND l.metadata->>'outcome'='waitlisted' AND (l.metadata->>'approvedAt')::timestamptz=p_approved_at ELSE false END) THEN
    INSERT INTO public.event_activity_log(event_id,actor_id,action,metadata)
      VALUES(p_event_id,p_actor_id,'join_request_approved',jsonb_build_object('targetUserId',p_user_id,'outcome','waitlisted','approvedAt',p_approved_at));
  END IF;
  RETURN outcome;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_approved_guest(uuid,uuid,timestamptz,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.queue_approved_guest(uuid,uuid,timestamptz,uuid) TO service_role;

-- Somebody gives up their place, or with p_queue their place in the queue, and that is recorded. Answers what they had:
-- the status of the RSVP, waiting, or nothing. The queue has its own word in the log: an appeal reads "left" as a place given up.
CREATE OR REPLACE FUNCTION public.leave_event(p_event_id uuid,p_user_id uuid,p_queue boolean)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE had text;
BEGIN
  PERFORM 1 FROM public.events WHERE id=p_event_id FOR NO KEY UPDATE;
  IF p_queue THEN DELETE FROM public.event_waitlist WHERE event_id=p_event_id AND user_id=p_user_id RETURNING 'waiting' INTO had;
  ELSE DELETE FROM public.event_rsvps WHERE event_id=p_event_id AND user_id=p_user_id RETURNING status::text INTO had; END IF;
  IF had IS NULL THEN RETURN 'nothing'; END IF;
  -- The time of now, not of the start: this may have waited for an approval.
  INSERT INTO public.event_activity_log(event_id,actor_id,action,created_at)
    VALUES(p_event_id,p_user_id,CASE WHEN p_queue THEN 'left_waitlist' ELSE 'left' END,clock_timestamp());
  RETURN had;
END;
$$;
REVOKE ALL ON FUNCTION public.leave_event(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.leave_event(uuid,uuid,boolean) TO service_role;

DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.claim_invite_link_slot_for_user(uuid,uuid)'::regprocedure)<>'d0fd8f01b1f51df3fc69d6b22601b5ec'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.confirm_meetup_time(uuid,uuid,timestamptz,timestamptz)'::regprocedure)<>'e2fd1476a16ad62e57022e7834536074'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.trip_members_link_still_open()'::regprocedure)<>'645467639b53991a2cd1506816fe778c'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.count_event_share_link_use(uuid)'::regprocedure)<>'f3c2a0ca95104c3f215969c2e2872fc8'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.seat_approved_guest(uuid,uuid,timestamptz,uuid)'::regprocedure)<>'12cc7ce5dd2aa6ce8eda1ebb525c8c45'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.queue_approved_guest(uuid,uuid,timestamptz,uuid)'::regprocedure)<>'22257c876e49055e00e7460c4812d931'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.leave_event(uuid,uuid,boolean)'::regprocedure)<>'485dd5fc19d538eb5ff94e2f11bcec4a'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.approved_place_ended(uuid,uuid,timestamptz)'::regprocedure)<>'d51375de7360f7435a3991f6e81c5dd3' THEN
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
       WHERE f.pronamespace='public'::regnamespace AND f.proname IN ('confirm_meetup_time','claim_invite_link_slot_for_user','trip_members_link_still_open','count_event_share_link_use','seat_approved_guest','queue_approved_guest','leave_event','approved_place_ended')
         AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4470): only the server may run these functions';
  END IF;
END
$post$;
COMMIT;
