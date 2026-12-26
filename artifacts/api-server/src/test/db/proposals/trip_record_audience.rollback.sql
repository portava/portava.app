-- Restores the two functions and the two rules as they were before trip_record_audience.sql, and drops the question it added.
-- It opens the gap again: whoever holds only the record of an ended trip counts as one of its people in the database's own
-- rules. It refuses when the four passages are not there once each; run before that file, or twice, it changes nothing.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL search_path = pg_catalog;
DO $patch$
DECLARE
  -- [a function, or the table of a rule; its name; what stands there now; what stands there afterwards]
  swaps text[] := ARRAY[
    ['function', 'public.is_accepted_trip_member(uuid)',
     $t$SELECT authz.is_trip_crew(t_id) AND NOT authz.holds_only_trip_record(t_id, auth.uid());$t$,
     $t$SELECT authz.is_trip_crew(t_id);$t$],
    ['function', 'authz.shares_accepted_trip(uuid)',
     $t$ theirs ON theirs = mine
        WHERE NOT authz.holds_only_trip_record(mine, auth.uid())
          AND NOT authz.holds_only_trip_record(mine, other_id)
     );$t$,
     $t$ theirs ON theirs = mine
     );$t$],
    ['public.posts', 'posts_select_policy',
     $t$ AND authz.is_trip_crew(trip_id) AND (NOT authz.holds_only_trip_record(trip_id, auth.uid())))$t$,
     $t$ AND authz.is_trip_crew(trip_id))$t$],
    ['public.post_media', 'post_media_public_select',
     $t$ AND authz.is_trip_crew(p.trip_id) AND (NOT authz.holds_only_trip_record(p.trip_id, auth.uid())))$t$,
     $t$ AND authz.is_trip_crew(p.trip_id))$t$]];
  remark text := ' A place that came back only as the record of an ended trip does not count (authz.holds_only_trip_record).';
  body text[] := '{}'; note text;
  n int; here int; there int; untouched boolean := true; done boolean := true;
BEGIN
  FOR n IN 1..array_length(swaps, 1) LOOP
    body[n] := CASE WHEN swaps[n][1] = 'function' THEN pg_get_functiondef(to_regprocedure(swaps[n][2]))
      ELSE (SELECT pg_get_expr(polqual, polrelid) FROM pg_policy WHERE polrelid = to_regclass(swaps[n][1]) AND polname = swaps[n][2]) END;
    IF body[n] IS NULL THEN RAISE EXCEPTION 'ROLLBACK REFUSED (trip_record_audience): % is not there', swaps[n][2]; END IF;
    here := (length(body[n]) - length(replace(body[n], swaps[n][3], ''))) / length(swaps[n][3]);
    there := (length(body[n]) - length(replace(body[n], swaps[n][4], ''))) / length(swaps[n][4]);
    untouched := untouched AND here = 1 AND there = 0;
    done := done AND here = 0 AND there = 1;
  END LOOP;
  IF done THEN RETURN; END IF; -- it has run already
  IF NOT untouched THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (trip_record_audience): one of the two functions or two rules is not the one this changes';
  END IF;
  FOR n IN 1..array_length(swaps, 1) LOOP
    IF swaps[n][1] = 'function' THEN
      EXECUTE replace(body[n], swaps[n][3], swaps[n][4]);
      note := coalesce(obj_description(swaps[n][2]::regprocedure), '');
      EXECUTE format('COMMENT ON FUNCTION %s IS %L', swaps[n][2], replace(note, remark, ''));
    ELSE
      EXECUTE format('ALTER POLICY %I ON %s USING (%s)', swaps[n][2], swaps[n][1], replace(body[n], swaps[n][3], swaps[n][4]));
    END IF;
  END LOOP;
END $patch$;
DROP FUNCTION IF EXISTS authz.holds_only_trip_record(uuid, uuid);
COMMIT;
