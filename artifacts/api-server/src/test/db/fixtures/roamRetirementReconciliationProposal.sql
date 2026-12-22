-- PROPOSAL for review (D16-1 and D16-2). Not a migration: Codex assigns the number and adds the ledger entry.
-- Loaded only into disposable databases by roamRetirementReconciliation.db.test.ts. Changes rows only, no function.
--
-- When a linked Roam request closes, 4330 retires the unsent reviews that compete with it. Two cases are missed:
-- a request withdrawn before 4330 whose booker then asked again for the same outing, because that row names only the
-- newer request (D16-1), and a request closed while the 4330 triggers were rolled back, because applying 4330 again
-- skips its first backfill (D16-2). Both are repaired by calling 4330's own function for every closed linked request.
--
-- Run it once, right after 4330 and 4391 are installed or installed again, while Roam is still paused. A review has no
-- creation time. Run later, it would also end reviews made after a withdrawal, and those people would have to approve again.
-- Only an unsent review gets a mark. Requests, parties, receipts and jobs stay as they are. A second run changes nothing.
-- There is no rollback: an ended review is made again by its travelers.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $reconcile$
DECLARE
  prior record;
  closed integer:=0;
  already bigint;
  ended bigint;
BEGIN
  IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE) THEN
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
