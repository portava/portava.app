-- Reverse 4495_discovery_event_range.sql only. Pause discovery writers and drain requests first.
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
  IF md5(pg_get_indexdef(to_regclass('public.rank_events_discovery_item_served_idx')))
      IS DISTINCT FROM 'e4f449f6ec810ff99b98bd66868f3083' THEN
    RAISE EXCEPTION 'Missing or changed rank_events_discovery_item_served_idx';
  END IF;
  DELETE FROM public.schema_migration_ledger
    WHERE filename = '4495_discovery_event_range.sql'
      AND checksum = '589562db8266c20604f932bee50720efd4d81726e555f874a2ee16aac7c5f101';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing or changed 4495 receipt'; END IF;
END
$guard$;
DROP INDEX public.rank_events_discovery_item_served_idx;
COMMIT;
