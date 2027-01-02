-- Rollback for 4381_stamp_non_repeatable_once.sql. Removes only its triggers and
-- functions; no stamp row is changed. awardStamp's read-then-insert check remains,
-- so concurrent awards from two sources can again both insert.
BEGIN;
DROP TRIGGER IF EXISTS stamp_definitions_live_once ON public.stamp_definitions;
DROP TRIGGER IF EXISTS user_stamps_live_once ON public.user_stamps;
DROP FUNCTION IF EXISTS public.stamp_definitions_live_once();
DROP FUNCTION IF EXISTS public.user_stamps_live_once();
DELETE FROM public.schema_migration_ledger WHERE filename='4381_stamp_non_repeatable_once.sql';
COMMIT;
