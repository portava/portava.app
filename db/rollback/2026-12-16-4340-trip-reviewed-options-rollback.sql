BEGIN;
-- The comparison calls this projection.
DO $order$ BEGIN
 IF to_regprocedure('public.reviewed_trail_option_bookings(uuid,uuid,uuid,uuid,bigint)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4342 before 4340'; END IF;
END $order$;
-- Restore the previous shadow reader first. No review, receipt, assignment
-- or payment is owned by this projection.
DROP FUNCTION public.reviewed_trail_options(uuid,uuid,uuid,uuid,bigint);
DELETE FROM public.schema_migration_ledger WHERE filename='4340_trip_reviewed_options.sql';
COMMIT;
