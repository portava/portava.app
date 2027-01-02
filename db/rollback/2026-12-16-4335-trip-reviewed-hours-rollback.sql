BEGIN;
-- Retain every source review, revision, grant and receipt. The previous
-- access projection stays available and cannot infer opening hours.
DROP VIEW public.trip_opportunity_place_reviews;
DELETE FROM public.schema_migration_ledger WHERE filename='4335_trip_reviewed_hours.sql';
COMMIT;
