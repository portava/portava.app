-- Every unsent handover to the Roam coordinator from before the rollout is given again (D8-1 and D13-1, one cause;
-- owner decision of 2026-12-22). Changes rows only, no function and no table.
--
-- Before 4363 a member could withdraw approval and give it again, and the booker's earlier handover became usable again.
-- Nothing recorded that, so 4363 cannot tell such a grant from one whose approval never lapsed, and leaves both able to
-- send a request. The owner decided that incomplete history needs a fresh handover. This ends every grant that has sent
-- nothing, with or without a queued job, through the installed owner. Each member's approval is kept. Requests that were
-- sent, their receipts, seats and retired reviews are not touched.
--
-- Order: 4343, 4363, 4369, 4391, then 4428, 4429, 4430, 4431, 4432, all in one pause of Roam. Pause Roam
-- (shared_moments_enabled off), stop the Roam workers, wait 30 seconds for their last lease, install all five, then
-- resume. The steps are in docs/qualification/roam/apply-4428-4432.md. When a lock is not free within three seconds
-- nothing has changed: run it again.
-- 4430 has ended the handovers of the outings still to come and has told their bookers. This step takes the ones 4430
-- leaves, which are those of outings that are over or no longer offered, and it tells nobody. So it needs 4430 first. A
-- paired Trail stop whose handover is ended can only be sent again with 4429, so it needs that too.
--
-- This runs once, before Roam resumes. Nothing dates a grant: run later, it would also end handovers made under the
-- current rules. So it refuses unless Roam is paused, and once its receipt is in the ledger it changes nothing. Only a
-- database that has neither the switch nor a single Roam review, so a new one, is let through without a pause.
-- Members removed and restored before 4343 are asked again by 4430 (D13-2), not here.
--
-- Rollback: db/rollback/2026-12-27-4432-roam-fresh-handover-rollback.sql. An ended handover stays ended: the booker hands
-- over again. The file only gives the receipt back, so that this runs again after 4363 was rolled back and installed again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $handover$
DECLARE
  pending record;
  ended integer:=0;
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    IF EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename='4432_roam_fresh_handover.sql') THEN
      RAISE NOTICE '4432 has run here before. Nothing changes';
      RETURN;
    END IF;
  END IF;
  IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
     AND (EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled') OR EXISTS (SELECT FROM public.roam_trip_links)) THEN
    RAISE EXCEPTION 'Pause the Roam owner before ending unsent handovers';
  END IF;
  IF to_regprocedure('public.roam_fence_delegation(uuid)') IS NULL OR NOT EXISTS (SELECT FROM pg_proc
      WHERE oid=to_regprocedure('public.roam_coordinate(uuid,uuid,text,jsonb)') AND prosrc LIKE '%roam_fence_delegation(l.id)%') THEN
    RAISE EXCEPTION 'Install 4363 before ending unsent handovers';
  END IF;
  -- Only the restart tells a booker to ask for the places again. This step leaves no trace of a handover it ends.
  IF to_regclass('public.roam_approval_restarts') IS NULL THEN
    RAISE EXCEPTION 'Install 4430 before ending unsent handovers';
  END IF;
  LOCK TABLE public.roam_trip_links, public.roam_delegations IN SHARE ROW EXCLUSIVE MODE;
  IF to_regclass('public.trail_mixed_recoveries') IS NOT NULL THEN
    IF EXISTS (SELECT FROM public.roam_trip_links l JOIN public.roam_delegations d ON d.link=l.id
        JOIN public.roam_core_jobs j ON j.link=l.id JOIN public.trail_mixed_recoveries m ON m.roam=j.operation
        WHERE l.receipt IS NULL AND l.retired_by_request IS NULL)
      AND NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('public.trail_mixed_register(uuid,uuid,uuid,jsonb)')
        AND position('roam=x.roam,roam_dispatch_digest=NULL' IN prosrc)>0) THEN
      RAISE EXCEPTION 'Install 4429 before ending the handover of a paired stop';
    END IF;
  END IF;
  FOR pending IN
    SELECT l.id,l.booker FROM public.roam_trip_links l
    WHERE l.receipt IS NULL AND l.retired_by_request IS NULL
      AND EXISTS (SELECT FROM public.roam_delegations d WHERE d.link=l.id)
    ORDER BY l.id
  LOOP
    IF public.roam_coordinate(pending.booker,pending.id,'undelegate','{}') IS DISTINCT FROM '{"delegated":false}'::jsonb THEN
      RAISE EXCEPTION 'The owner did not end the handover of %',pending.id;
    END IF;
    ended:=ended+1;
  END LOOP;
  IF EXISTS (SELECT FROM public.roam_trip_links l JOIN public.roam_delegations d ON d.link=l.id
             WHERE l.receipt IS NULL AND l.retired_by_request IS NULL) THEN
    RAISE EXCEPTION 'An unsent handover is left';
  END IF;
  RAISE NOTICE 'unsent handovers ended: %',ended;
END
$handover$;
COMMIT;
