-- PROPOSAL rollback. Fails, and changes nothing, if a group has already made a
-- fresh request after a refusal: both reviews are real and neither is removed.
BEGIN;
LOCK TABLE public.roam_trip_links IN SHARE ROW EXCLUSIVE MODE;
DROP INDEX public.roam_current_trip_review;
CREATE UNIQUE INDEX roam_current_trip_review
  ON public.roam_trip_links(stop_id,stop_version,outing_id,booker,checkpoint)
  WHERE retired_by_request IS NULL;
COMMIT;
