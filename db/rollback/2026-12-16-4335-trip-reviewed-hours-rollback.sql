BEGIN;
-- Retain every source review, revision, grant and receipt. The previous
-- access projection stays available and cannot infer opening hours.
DROP VIEW public.trip_opportunity_place_reviews;
COMMIT;
