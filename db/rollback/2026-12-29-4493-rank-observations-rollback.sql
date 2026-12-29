-- Reverse 4493_rank_events_behavior_observations.sql only. Pause discovery writers and drain requests first.
-- Keep the events. Revert only the reviewed index.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
DO $pause$
BEGIN
  IF current_setting('rumazi.discovery_writers_paused', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Confirm discovery writers are paused';
  END IF;
END
$pause$;
DO $guard$
BEGIN
  IF md5(pg_get_indexdef(to_regclass('public.rank_events_behavior_observations_idx')))
      IS DISTINCT FROM '32f8004aee9eabdd0c3f7ce292b4d18a' THEN
    RAISE EXCEPTION 'Missing or changed rank_events_behavior_observations_idx';
  END IF;
  DELETE FROM public.schema_migration_ledger
    WHERE filename = '4493_rank_events_behavior_observations.sql'
      AND checksum = '8752b7d887bba02eda6329e33ba599145b4b271bee641c479ca9659de8100705';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing or changed 4493 receipt'; END IF;
END
$guard$;
DROP INDEX public.rank_events_behavior_observations_idx;
COMMIT;
