-- PROPOSAL for review (D8-1 and D13-1, one cause). Not a migration: Codex assigns the number and adds the ledger entry.
-- Loaded only into disposable databases by roamRetirementReconciliation.db.test.ts and bookingOwnerLegacyGrants.db.test.ts.
-- Changes rows only, no function. The statement is Chat 05's (9d4ffe67d, decision 1 of 2026-12-22).
--
-- Before 4363 a member could withdraw approval and give it again, and the booker's earlier handover became usable again.
-- Nothing recorded that, so 4363 cannot tell such a grant from one whose approval never lapsed, and leaves both able to
-- send a request. The owner decided that incomplete history needs a fresh handover. This ends every grant that has sent
-- nothing, with or without a queued job, through the installed owner. Each member's approval is kept. Requests that were
-- sent, their receipts, seats and retired reviews are not touched.
--
-- Run it once, after 4343, 4363 and 4391, while Roam is still paused and the workers are drained. Nothing dates a grant:
-- run later, it would also end handovers made under the current rules. A second run changes nothing. There is no
-- rollback: the booker hands over again. Members removed and restored before 4343 are not asked again here (D13-2, open).
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $handover$
DECLARE
  pending record;
  ended integer:=0;
BEGIN
  IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE) THEN
    RAISE EXCEPTION 'Pause the Roam owner before ending unsent handovers';
  END IF;
  IF to_regprocedure('public.roam_fence_delegation(uuid)') IS NULL OR NOT EXISTS (SELECT FROM pg_proc
      WHERE oid=to_regprocedure('public.roam_coordinate(uuid,uuid,text,jsonb)') AND prosrc LIKE '%roam_fence_delegation(l.id)%') THEN
    RAISE EXCEPTION 'Install 4363 before ending unsent handovers';
  END IF;
  LOCK TABLE public.roam_trip_links, public.roam_delegations IN SHARE ROW EXCLUSIVE MODE;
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
