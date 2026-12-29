-- A copy of a trip holds each place and each event once. Tested by src/test/db/tripMembershipRaces.db.test.ts.
--
-- Two members may each have put the same place or event into the plan for themselves. When both show it to the trip, the plan
-- lists both (4480). The page for a copy offers both, and trip_place_snapshot put both into the new trip in the name of
-- whoever copies. There the second one is refused, so the whole copy failed, at every attempt.
--
-- Now the second one is left out, and the copy keeps the order in which the plans were chosen. The receipt still names the
-- whole choice, so the same tap again is answered with the same copy. An export lists what was chosen, as before.
--
-- One passage is added to trip_place_snapshot (4294), and nothing else changes in it. No row is changed. The server calls the
-- function as before, so an earlier server works on with it, and this server works on without it.
-- Safe to run again. Rollback: db/rollback/2026-12-29-4488-trip-copy-each-place-once-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $patch$
DECLARE
  target constant regprocedure := to_regprocedure('public.trip_place_snapshot(uuid,uuid,bigint,uuid[],uuid)');
  installed constant text := (SELECT md5(prosrc) FROM pg_proc WHERE oid = target);
  begins constant text := $t$ FOR entry IN SELECT value FROM jsonb_array_elements(rows) LOOP
$t$;
  once constant text := $t$  -- 4488. Two people may have shared the same place or event. The copy holds it once.
  CONTINUE WHEN EXISTS(SELECT FROM public.trip_plan_items i WHERE i.trip_id=dest AND i.source_type=coalesce(entry->>'source_type','place')
   AND i.source_id=coalesce(entry->>'source_id',entry->>'place'));
$t$;
BEGIN
  IF installed IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4488): trip_place_snapshot is not installed'; END IF;
  IF installed = 'e7998cffdafb8a3ae79abaada78aaf10' THEN RETURN; END IF; -- it is there already
  IF installed <> 'c00b9412f2ac7d379fd0b849cd795e77' THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4488): trip_place_snapshot is not a text this file knows (found %)', installed;
  END IF;
  EXECUTE replace(pg_get_functiondef(target), begins, begins || once);
END
$patch$;
REVOKE ALL ON FUNCTION public.trip_place_snapshot(uuid,uuid,bigint,uuid[],uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trip_place_snapshot(uuid,uuid,bigint,uuid[],uuid) TO service_role;

DO $post$
DECLARE f pg_proc;
BEGIN
  SELECT * INTO f FROM pg_proc WHERE oid = 'public.trip_place_snapshot(uuid,uuid,bigint,uuid[],uuid)'::regprocedure;
  IF md5(f.prosrc) <> 'e7998cffdafb8a3ae79abaada78aaf10' OR NOT f.prosecdef OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public'] THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4488): trip_place_snapshot was not written as expected (found %)', md5(f.prosrc);
  END IF;
  IF EXISTS (SELECT FROM aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) g WHERE g.grantee NOT IN (f.proowner, 'service_role'::regrole::oid))
     OR NOT has_function_privilege('service_role', f.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4488): the server, and only the server, may copy a trip';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
