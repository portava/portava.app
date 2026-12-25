-- Removes the two indexes of event_lists_lookup.sql, and only those that it built or marked. Nothing depends on them:
-- the lists give the same answers without them, slower. No stored state stops it.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $drop$
DECLARE one name;
BEGIN
  FOREACH one IN ARRAY ARRAY['events_not_over_idx','events_city_trgm_idx']::name[] LOOP
    IF obj_description(to_regclass(format('public.%I',one)),'pg_class') LIKE 'event_lists_lookup:%' THEN
      EXECUTE format('DROP INDEX public.%I',one); END IF;
  END LOOP;
END $drop$;
COMMIT;
