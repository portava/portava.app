BEGIN;
-- Pause linked comparisons before reverting the reader. Keep the original
-- authorized options, itineraries, observations and obligations intact.
DROP FUNCTION public.reviewed_trail_option_bookings(uuid,uuid,uuid,uuid,bigint);
DELETE FROM public.schema_migration_ledger WHERE filename='4342_trail_option_bookings.sql';
COMMIT;
