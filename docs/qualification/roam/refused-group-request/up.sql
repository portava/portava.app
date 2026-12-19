-- PROPOSAL. Not numbered, not applied. Pause Roam submissions before applying.
-- A refused group request keeps its receipt, but no longer holds the one open
-- review that a booker may have for a stop, outing and meeting revision.
-- "pending" is the only outcome of a submitted group request that was admitted.
BEGIN;
LOCK TABLE public.roam_trip_links IN SHARE ROW EXCLUSIVE MODE;
DROP INDEX public.roam_current_trip_review;
CREATE UNIQUE INDEX roam_current_trip_review
  ON public.roam_trip_links(stop_id,stop_version,outing_id,booker,checkpoint)
  WHERE retired_by_request IS NULL AND (receipt IS NULL OR receipt->>'outcome'='pending');
COMMIT;
