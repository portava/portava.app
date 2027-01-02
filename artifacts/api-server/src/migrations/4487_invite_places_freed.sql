-- A place on a trip invite link that somebody took without joining is free again. Tested by
-- src/test/db/inviteSlotReconcile.db.test.ts. Applied nowhere.
--
-- claim_invite_link_slot_for_user counts a use of the link and stores an attempt, and the server then adds the member. When it
-- stops in between, nobody has the place. reconcile_invite_link_slots (0111) gives it back, but it failed with "column
-- reference link_id is ambiguous" (42702) as soon as it found one: its result columns have the names of the table columns.
-- Everything it did was undone, so one such place kept all others from being freed too, on every run.
--
-- The new text names its tables. Name, arguments, result and rights stay. It also no longer decides on what it read before
-- it had the locks: a guest who is joining at that moment keeps the place, and the use of the link stays counted. It waits
-- for nobody. A trip, link or attempt that somebody holds is left for the next run.
--
-- Rows: none is changed here. The next run of the job frees the places that are stranded now.
-- The earlier server works on with it. Safe to run again.
-- Rollback: db/rollback/2026-12-29-4487-invite-places-freed-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE installed text := (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.reconcile_invite_link_slots(integer)'));
BEGIN
  -- Nothing is replaced that is not the text this file was written for: the one of 0111, or its own.
  IF installed IS NULL OR installed NOT IN ('acf7d2ea31a9aadf7d52f3fe6e0f2aca','97d122798808904365b6854a43a7f075') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4487): reconcile_invite_link_slots is not a text this file knows (found %)',coalesce(installed,'none');
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.reconcile_invite_link_slots(min_age_minutes integer DEFAULT 5)
RETURNS TABLE (link_id uuid, user_id uuid, claimed_at timestamptz, trip_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  before_that timestamptz := now() - make_interval(mins => min_age_minutes);
  link record;
BEGIN
  FOR link IN SELECT l.id, l.trip_id FROM trip_invite_links l WHERE EXISTS (SELECT FROM trip_invite_link_attempts a
      WHERE a.link_id = l.id AND a.claimed_at < before_that
        AND NOT EXISTS (SELECT FROM trip_members m WHERE m.trip_id = l.trip_id AND m.user_id = a.user_id)) LOOP
    -- A guest who is joining holds the trip and then the link, and one who claims a place holds the link.
    PERFORM FROM trips t WHERE t.id = link.trip_id FOR NO KEY UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    PERFORM FROM trip_invite_links l WHERE l.id = link.id FOR NO KEY UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    -- A new statement: it sees whoever became a member until the trip was locked.
    RETURN QUERY
      WITH stranded AS (
        SELECT a.user_id FROM trip_invite_link_attempts a WHERE a.link_id = link.id AND a.claimed_at < before_that
          AND NOT EXISTS (SELECT FROM trip_members m WHERE m.trip_id = link.trip_id AND m.user_id = a.user_id)
        FOR UPDATE SKIP LOCKED),
      freed AS (
        DELETE FROM trip_invite_link_attempts a USING stranded s WHERE a.link_id = link.id AND a.user_id = s.user_id
        RETURNING a.link_id, a.user_id, a.claimed_at),
      counted AS (
        UPDATE trip_invite_links l SET use_count = greatest(0, l.use_count - f.places)
          FROM (SELECT count(*)::integer AS places FROM freed) f WHERE l.id = link.id AND f.places > 0)
      SELECT f.link_id, f.user_id, f.claimed_at, link.trip_id FROM freed f;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.reconcile_invite_link_slots(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_invite_link_slots(integer) TO service_role;

DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.reconcile_invite_link_slots(integer)'::regprocedure)<>'97d122798808904365b6854a43a7f075' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4487): reconcile_invite_link_slots was not written as expected';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.oid='public.reconcile_invite_link_slots(integer)'::regprocedure AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid))
     OR NOT has_function_privilege('service_role','public.reconcile_invite_link_slots(integer)','EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4487): the server, and only the server, may run the function';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
