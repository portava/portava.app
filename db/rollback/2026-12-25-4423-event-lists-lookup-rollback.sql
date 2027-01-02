-- Removes the two indexes of 4423_event_lists_lookup.sql, and only those that it built or marked. Nothing depends on them:
-- the lists give the same answers without them, slower. No stored state stops it.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $drop$
DECLARE one name;
BEGIN
  FOREACH one IN ARRAY ARRAY['events_not_over_idx','events_city_trgm_idx']::name[] LOOP
    IF obj_description(to_regclass(format('public.%I',one)),'pg_class') LIKE '4423:%' THEN
      EXECUTE format('DROP INDEX public.%I',one); END IF;
  END LOOP;
END $drop$;
DELETE FROM public.schema_migration_ledger WHERE filename='4423_event_lists_lookup.sql';
COMMIT;
