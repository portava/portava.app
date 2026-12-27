-- Ends unsent Roam reviews that a closed request should have ended already. Changes rows only, no function and no table.
--
-- When a linked Roam request closes, 4330 retires the unsent reviews that compete with it. Two cases are missed:
-- a request withdrawn before 4330 whose booker then asked again for the same outing, because that row names only the
-- newer request (D16-1), and a request closed while the 4330 triggers were rolled back, because applying 4330 again
-- skips its first backfill (D16-2). Both are repaired by calling 4330's own function for every closed linked request.
--
-- Only an unsent review gets a mark. Requests, parties, receipts and jobs stay as they are.
--
-- Order: 4343, 4363, 4369, 4391, then 4428, 4429, 4430, 4431, 4432, all in one pause of Roam. Pause Roam
-- (shared_moments_enabled off), stop the Roam workers, wait 30 seconds for their last lease, install all five, then
-- resume. The steps are in docs/qualification/roam/apply-4428-4432.md. When a lock is not free within three seconds
-- nothing has changed: run it again.
--
-- This runs once, before Roam resumes on 4391. A review has no creation time. Run later, it would also end reviews made
-- after a withdrawal, and those people would have to approve again. So it refuses unless Roam is paused, and once its
-- receipt is in the ledger it changes nothing. Only a database that has neither the switch nor a single Roam review, so
-- a new one, is let through without a pause.
--
-- Rollback: db/rollback/2026-12-27-4428-roam-retirement-reconciliation-rollback.sql. An ended review stays ended: its
-- travelers make it again. The file only gives the receipt back, so that this runs again after 4330 was rolled back and
-- installed again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $reconcile$
DECLARE
  prior record;
  closed integer:=0;
  already bigint;
  ended bigint;
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    IF EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename='4428_roam_retirement_reconciliation.sql') THEN
      RAISE NOTICE '4428 has run here before. Nothing changes';
      RETURN;
    END IF;
  END IF;
  IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
     AND (EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled') OR EXISTS (SELECT FROM public.roam_trip_links)) THEN
    RAISE EXCEPTION 'Pause the Roam owner before reconciling closed requests';
  END IF;
  -- Computed from the text of 4330 with the two edits of 4391.
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.roam_retire_competing_reviews(uuid,uuid,uuid)'))
     IS DISTINCT FROM '942a71204601b3fe80a28a9626db0216' THEN
    RAISE EXCEPTION 'roam_retire_competing_reviews is not the 4391 body';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND (tgrelid,tgname) IN (
      ('public.roam_parties'::regclass,'roam_retire_alternates'),
      ('public.roam_occurrences'::regclass,'roam_retire_arrived_alternates')))<>2 THEN
    RAISE EXCEPTION 'Install the 4330 retirement triggers first';
  END IF;
  -- The order of 4330's own backfill. Nothing can close or be sent meanwhile.
  LOCK TABLE public.roam_occurrences, public.roam_parties, public.roam_trip_links IN SHARE ROW EXCLUSIVE MODE;
  SELECT count(*) INTO already FROM public.roam_trip_links WHERE retired_by_request IS NOT NULL;
  FOR prior IN
    SELECT l.id,l.outing_id,l.booker FROM public.roam_trip_links l JOIN public.roam_occurrences o ON o.id=l.outing_id
      LEFT JOIN public.roam_parties p ON p.outing_id=l.outing_id AND p.booker_id=l.booker AND p.request_id=l.id
    WHERE l.receipt IS NOT NULL AND (p.state IN ('withdrawn','closed') OR (p.state='checked_in' AND NOT o.active)
      -- The booker's newer request took the row. Only the owner's own receipt proves that this one was withdrawn.
      OR (p.request_id IS NULL AND EXISTS (SELECT FROM public.roam_admission_receipts r
        WHERE r.outing_id=l.outing_id AND r.actor_id=l.booker AND r.command->>'action'='withdraw'
          AND r.command->>'requestId'=l.id::text AND r.outcome->>'outcome'='withdrawn')))
    ORDER BY l.id
  LOOP
    PERFORM public.roam_retire_competing_reviews(prior.id,prior.outing_id,prior.booker);
    closed:=closed+1;
  END LOOP;
  SELECT count(*)-already INTO ended FROM public.roam_trip_links WHERE retired_by_request IS NOT NULL;
  IF ended>1000 THEN
    RAISE EXCEPTION 'Would end % reviews. Look at them before running this',ended;
  END IF;
  RAISE NOTICE 'closed linked requests: %, reviews ended: %',closed,ended;
END
$reconcile$;
COMMIT;
