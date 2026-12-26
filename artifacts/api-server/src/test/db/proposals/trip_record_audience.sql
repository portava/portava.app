-- PROPOSAL, not a migration. Unnumbered; the integration owner assigns the number, after 3985 and 4399. Only
-- tripRecordAudience.db.test.ts applies this file, in a throwaway database.
--
-- After an appeal about a trip that has ended, a person's place comes back only as a record: an accepted row in
-- trip_members with permissions.access = 'retained_record_only' (3979). They may read the trip and change nothing. For the
-- server such a place is no place among the trip's people now (isLiveTripMember, isCurrentCrew). The database's own rules
-- still counted every accepted row, so for a request that does not go through the server they admitted
--   * this person to the posts for a trip's people, their photos and their postcards, to writing such a post, and to the
--     trip_only highlights and the availability of everybody on it;
--   * everybody on it to the trip_only highlights and the availability of this person.
--
-- After this file none of that counts, for either of the two. Two trips are two questions: whoever shares another trip, on
-- which both have a full place, still sees what that one opens. Their own rows stay theirs, and so does what is public.
--
-- How:
--   * authz.holds_only_trip_record(trip, person) is the one new question. It is false when there is no row, so the owner of
--     a trip without a row stays on it (trips.owner_id), and it reads no other access;
--   * public.is_accepted_trip_member asks it. can_see_post, can_see_postcard and can_post_to_trip ask that function, and
--     nothing else does. posts has two reading rules, and either one opens a post: posts_select goes through can_see_post;
--   * authz.shares_accepted_trip asks it for both people: highlights_select_active, ua_trip_select and qas_trip_select;
--   * posts_select_policy and post_media_public_select ask it beside authz.is_trip_crew.
-- authz.is_trip_crew, accepted_trip_ids, is_accepted_trip_member(trip, person), accepted_trip_role and can_see_trip are left
-- alone: the trip's own tables and the trip kernel ask them, and the record of a trip has to stay readable.
--
-- 4399 takes the right to read or write these tables directly from every client. Where it is applied, no client reaches these
-- rules at all, and this file is the second lock: it holds if a right is ever given back.
--
-- It replaces four exact passages and refuses when they are not there once each. A second run changes nothing. No row is
-- read or changed. ALTER POLICY locks posts and post_media until COMMIT; it waits at most three seconds for them.
-- What has to be registered with the number: docs/qualification/trip-record-audience-20261226.md.
-- Rollback: trip_record_audience.rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL search_path = pg_catalog; -- so that the rules are read and written with every name in full

CREATE OR REPLACE FUNCTION authz.holds_only_trip_record(t_id uuid, u_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.trip_members m
     WHERE m.trip_id = t_id
       AND m.user_id = u_id
       AND m.permissions->>'access' = 'retained_record_only'
  );
$fn$;
COMMENT ON FUNCTION authz.holds_only_trip_record(uuid, uuid) IS
  'True when the named person holds the trip only as the record that an appeal gave back after it had ended (trip_members.permissions.access = retained_record_only). lib/tripRetainedRecordGuard.ts retainedAccessOf is the same question on the server. SECURITY DEFINER, because the rows of others are not readable to the person who asks. In authz, so that PostgREST does not offer it. anon and authenticated need EXECUTE: a rule runs with the rights of the reader.';
REVOKE ALL ON FUNCTION authz.holds_only_trip_record(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authz.holds_only_trip_record(uuid, uuid) TO anon, authenticated, service_role;

DO $patch$
DECLARE
  -- [a function, or the table of a rule; its name; what stands there now; what stands there afterwards]
  swaps text[] := ARRAY[
    ['function', 'public.is_accepted_trip_member(uuid)',
     $t$SELECT authz.is_trip_crew(t_id);$t$,
     $t$SELECT authz.is_trip_crew(t_id) AND NOT authz.holds_only_trip_record(t_id, auth.uid());$t$],
    ['function', 'authz.shares_accepted_trip(uuid)',
     $t$ theirs ON theirs = mine
     );$t$,
     $t$ theirs ON theirs = mine
        WHERE NOT authz.holds_only_trip_record(mine, auth.uid())
          AND NOT authz.holds_only_trip_record(mine, other_id)
     );$t$],
    ['public.posts', 'posts_select_policy',
     $t$ AND authz.is_trip_crew(trip_id))$t$,
     $t$ AND authz.is_trip_crew(trip_id) AND (NOT authz.holds_only_trip_record(trip_id, auth.uid())))$t$],
    ['public.post_media', 'post_media_public_select',
     $t$ AND authz.is_trip_crew(p.trip_id))$t$,
     $t$ AND authz.is_trip_crew(p.trip_id) AND (NOT authz.holds_only_trip_record(p.trip_id, auth.uid())))$t$]];
  remark text := ' A place that came back only as the record of an ended trip does not count (authz.holds_only_trip_record).';
  body text[] := '{}'; note text;
  n int; here int; there int; untouched boolean := true; done boolean := true;
BEGIN
  FOR n IN 1..array_length(swaps, 1) LOOP
    body[n] := CASE WHEN swaps[n][1] = 'function' THEN pg_get_functiondef(to_regprocedure(swaps[n][2]))
      ELSE (SELECT pg_get_expr(polqual, polrelid) FROM pg_policy WHERE polrelid = to_regclass(swaps[n][1]) AND polname = swaps[n][2]) END;
    IF body[n] IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (trip_record_audience): % is not there', swaps[n][2]; END IF;
    here := (length(body[n]) - length(replace(body[n], swaps[n][3], ''))) / length(swaps[n][3]);
    there := (length(body[n]) - length(replace(body[n], swaps[n][4], ''))) / length(swaps[n][4]);
    untouched := untouched AND here = 1 AND there = 0;
    done := done AND here = 0 AND there = 1;
  END LOOP;
  IF done THEN RETURN; END IF; -- it has run already
  IF NOT untouched THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (trip_record_audience): one of the two functions or two rules is not the one this changes';
  END IF;
  FOR n IN 1..array_length(swaps, 1) LOOP
    IF swaps[n][1] = 'function' THEN
      EXECUTE replace(body[n], swaps[n][3], swaps[n][4]);
      note := coalesce(obj_description(swaps[n][2]::regprocedure), '');
      EXECUTE format('COMMENT ON FUNCTION %s IS %L', swaps[n][2], note || remark);
    ELSE
      EXECUTE format('ALTER POLICY %I ON %s USING (%s)', swaps[n][2], swaps[n][1], replace(body[n], swaps[n][3], swaps[n][4]));
    END IF;
  END LOOP;
END $patch$;
COMMIT;
