-- Rollback of artifacts/api-server/src/migrations/4488_trip_copy_each_place_once.sql.
--
-- It takes the passage of 4488 out of trip_place_snapshot and leaves the text of 4294 behind. No row changes: copies that were
-- made stay. The server may run on. The fault that comes back: a trip cannot be copied when two of the chosen plans name the
-- same place or event.
-- It refuses when the function is not the text of 4488: a later migration changed it, undo that one first. Afterwards 4488 can
-- be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $patch$
DECLARE
  target constant regprocedure := to_regprocedure('public.trip_place_snapshot(uuid,uuid,bigint,uuid[],uuid)');
  installed constant text := (SELECT md5(prosrc) FROM pg_proc WHERE oid = target);
  once constant text := $t$  -- 4488. Two people may have shared the same place or event. The copy holds it once.
  CONTINUE WHEN EXISTS(SELECT FROM public.trip_plan_items i WHERE i.trip_id=dest AND i.source_type=coalesce(entry->>'source_type','place')
   AND i.source_id=coalesce(entry->>'source_id',entry->>'place'));
$t$;
BEGIN
  IF installed IS NULL OR installed = 'c00b9412f2ac7d379fd0b849cd795e77' THEN RAISE EXCEPTION '4488 is not installed'; END IF;
  IF installed <> 'e7998cffdafb8a3ae79abaada78aaf10' THEN
    RAISE EXCEPTION 'trip_place_snapshot is not the text of 4488 (found %): undo what changed it later first', installed;
  END IF;
  EXECUTE replace(pg_get_functiondef(target), once, '');
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = target) <> 'c00b9412f2ac7d379fd0b849cd795e77' THEN
    RAISE EXCEPTION 'the text of 4294 did not come back';
  END IF;
END
$patch$;
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4488_trip_copy_each_place_once.sql';
  END IF;
END
$receipt$;
NOTIFY pgrst, 'reload schema';
COMMIT;
