BEGIN;
-- Drain the calendar endpoint. Retain private links and their deletion cascades.
DROP FUNCTION public.roam_calendar(uuid,text,uuid);
DELETE FROM public.schema_migration_ledger WHERE filename='4389_roam_calendar.sql';
COMMIT;
