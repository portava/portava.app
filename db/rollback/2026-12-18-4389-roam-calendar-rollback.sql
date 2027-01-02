BEGIN;
-- 4391 changed roam_calendar. Installing 4389 again would put its own text back over that without a word.
DO $order$ BEGIN
 IF to_regprocedure('public.roam_apply_block_endings(public.roam_trip_links)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4391 before 4389'; END IF;
END $order$;
-- Drain the calendar endpoint. Retain private links and their deletion cascades.
DROP FUNCTION public.roam_calendar(uuid,text,uuid);
DELETE FROM public.schema_migration_ledger WHERE filename='4389_roam_calendar.sql';
COMMIT;
