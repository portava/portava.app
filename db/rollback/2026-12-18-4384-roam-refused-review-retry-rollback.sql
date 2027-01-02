BEGIN;
-- Pause submissions first. If a group has already retried, rebuilding
-- the stronger index fails atomically. Never discard a receipt to roll back.
LOCK TABLE public.roam_trip_links IN SHARE ROW EXCLUSIVE MODE;
DROP INDEX public.roam_current_trip_review;
CREATE UNIQUE INDEX roam_current_trip_review
  ON public.roam_trip_links(stop_id,stop_version,outing_id,booker,checkpoint)
  WHERE retired_by_request IS NULL;
DELETE FROM public.schema_migration_ledger WHERE filename='4384_roam_refused_review_retry.sql';
COMMIT;
