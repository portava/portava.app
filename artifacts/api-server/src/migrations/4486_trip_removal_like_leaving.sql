-- Whoever is taken off a trip is no longer awaited on it, as if they had left on their own. Tested by
-- src/test/db/tripRemovalLikeLeaving.db.test.ts. Applied nowhere.
--
-- trip_apply_departure (4440) clears what the crew still counts on when a traveler leaves. A removal by the organizer
-- deletes the member row and cleared none of it. The person stayed expected at an open meeting point, which kept the whole
-- trip in its safety state, and stayed in their subgroup, which could make no meeting point any more. This trigger does it
-- in the transaction of the removal, whether the kernel or the server itself deletes the row.
--
-- What a departure does, and a removal with this file:
--   where the person is said to be (trip_presence)     goes, as with a departure
--   their place in a subgroup                          ends, as with a departure
--   being awaited at an open meeting point             ends, as with a departure; whoever arrived stays in the record
--   invitations and votes, meetups still to come       go, as with a departure
--   an offer to take over the trip                     goes, as with a departure
--   attendance of plans                                stays: decided so in 4440, in the table and in the snapshot
--   their own live share, and their name on others'    not here: the server ends them right after the removal and tells
--                                                      whom it concerns. Ended here they would end without a word. Until
--                                                      then nobody is shown a share of or for somebody off the trip
-- The chat, private places, the audience of a plan, reviews and Roam have their own triggers on trip_members.
-- A departure (status 'left') is left to 4440. An invitation that is withdrawn or declined held no place and clears nothing.
--
-- Rows: once, the same is done for people who have no place on their trip any more: presence, subgroups and open meeting
-- points. The earlier and the later server both work with it and without it.
-- Safe to run again. Rollback: db/rollback/2026-12-29-4486-trip-removal-like-leaving-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE installed text := (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.trip_removal_like_leaving()'));
BEGIN
  IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4486): 4440 is not installed';
  END IF;
  IF installed IS NOT NULL AND installed<>'11c03f3aaffe2866aa0ba4f92b8a5990' THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4486): trip_removal_like_leaving is not a text this file knows (found %)',installed;
  END IF;
END
$guard$;

-- SECURITY DEFINER: the organizer deletes the row, and may not write to these tables.
CREATE OR REPLACE FUNCTION public.trip_removal_like_leaving()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  t public.trips%ROWTYPE;
  stamp timestamptz:=clock_timestamp();
  zone text; earliest timestamp; meetups_over timestamptz;
BEGIN
  SELECT * INTO t FROM public.trips WHERE id=OLD.trip_id;
  -- Without the trip everything of it goes. The organizer is on it with or without a member row.
  IF NOT FOUND OR t.owner_id=OLD.user_id THEN RETURN NULL; END IF;
  DELETE FROM public.trip_presence WHERE trip_id=t.id AND user_id=OLD.user_id;
  UPDATE public.trip_subgroup_members s SET left_at=stamp FROM public.trip_subgroups g
    WHERE g.id=s.subgroup_id AND g.trip_id=t.id AND s.user_id=OLD.user_id AND s.left_at IS NULL;
  DELETE FROM public.trip_meeting_checkpoint_participants a USING public.trip_meeting_checkpoints c
    WHERE c.id=a.checkpoint_id AND c.trip_id=t.id AND c.status='open' AND a.user_id=OLD.user_id
      AND a.arrival_state IN ('pending','en_route','late');
  -- When a meetup is over: the rule of trip_apply_departure (4440).
  zone:=coalesce((SELECT name FROM pg_catalog.pg_timezone_names WHERE name=t.timezone),'UTC');
  earliest:=CASE WHEN zone=t.timezone THEN stamp AT TIME ZONE zone ELSE (stamp AT TIME ZONE 'UTC')-interval '12 hours' END;
  meetups_over:=least(stamp,earliest AT TIME ZONE 'UTC');
  DELETE FROM public.meetup_time_votes v USING public.meetup_time_options o,public.meetups e
    WHERE o.id=v.option_id AND e.id=o.meetup_id AND e.trip_id=t.id AND v.user_id=OLD.user_id AND e.status<>'cancelled'
      AND coalesce(coalesce(e.ends_at,e.starts_at)>=meetups_over,e.approximate_date>=earliest::date,true);
  DELETE FROM public.meetup_invites a USING public.meetups e
    WHERE e.id=a.meetup_id AND e.trip_id=t.id AND a.user_id=OLD.user_id AND e.status<>'cancelled'
      AND coalesce(coalesce(e.ends_at,e.starts_at)>=meetups_over,e.approximate_date>=earliest::date,true);
  DELETE FROM public.trip_organizer_offers WHERE trip=t.id AND successor=OLD.user_id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.trip_removal_like_leaving() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_removal_like_leaving() TO service_role;

-- An invitation nobody answered can be stored as accepted with the role 'invited': that is no place on the trip.
DROP TRIGGER IF EXISTS trip_removal_like_leaving ON public.trip_members;
CREATE TRIGGER trip_removal_like_leaving AFTER DELETE ON public.trip_members FOR EACH ROW
  WHEN (OLD.status='accepted' AND OLD.role::text<>'invited') EXECUTE FUNCTION public.trip_removal_like_leaving();
DROP TRIGGER IF EXISTS trip_removal_like_leaving_status ON public.trip_members;
CREATE TRIGGER trip_removal_like_leaving_status AFTER UPDATE OF status,role ON public.trip_members FOR EACH ROW
  WHEN (OLD.status='accepted' AND OLD.role::text<>'invited' AND NEW.status<>'left' AND (NEW.status<>'accepted' OR NEW.role::text='invited'))
  EXECUTE FUNCTION public.trip_removal_like_leaving();

DO $rows$
DECLARE awaited integer; grouped integer; present integer;
BEGIN
  CREATE TEMP TABLE has_a_place ON COMMIT DROP AS
    SELECT id AS trip_id,owner_id AS user_id FROM public.trips
    UNION SELECT trip_id,user_id FROM public.trip_members WHERE status='accepted' AND role::text<>'invited';
  DELETE FROM public.trip_meeting_checkpoint_participants a USING public.trip_meeting_checkpoints c
    WHERE c.id=a.checkpoint_id AND c.status='open' AND a.arrival_state IN ('pending','en_route','late')
      AND NOT EXISTS (SELECT FROM has_a_place p WHERE p.trip_id=c.trip_id AND p.user_id=a.user_id);
  GET DIAGNOSTICS awaited=ROW_COUNT;
  UPDATE public.trip_subgroup_members s SET left_at=clock_timestamp() FROM public.trip_subgroups g
    WHERE g.id=s.subgroup_id AND s.left_at IS NULL
      AND NOT EXISTS (SELECT FROM has_a_place p WHERE p.trip_id=g.trip_id AND p.user_id=s.user_id);
  GET DIAGNOSTICS grouped=ROW_COUNT;
  DELETE FROM public.trip_presence s WHERE NOT EXISTS (SELECT FROM has_a_place p WHERE p.trip_id=s.trip_id AND p.user_id=s.user_id);
  GET DIAGNOSTICS present=ROW_COUNT;
  RAISE NOTICE '4486: people without a place: % no longer awaited, % out of a subgroup, % no longer shown as present',awaited,grouped,present;
END
$rows$;

DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.trip_removal_like_leaving()'::regprocedure)<>'11c03f3aaffe2866aa0ba4f92b8a5990' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4486): the function was not written as expected';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.trip_members'::regclass AND tgenabled='O'
       AND tgfoid='public.trip_removal_like_leaving()'::regprocedure)<>2 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4486): a trigger is not there';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.oid='public.trip_removal_like_leaving()'::regprocedure AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4486): only the server may run this function';
  END IF;
END
$post$;
COMMIT;
