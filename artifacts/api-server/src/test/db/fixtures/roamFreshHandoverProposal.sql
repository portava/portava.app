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
-- Order: 4343, 4363, 4369, 4391, trailPairedReapprovalProposal.sql, roamApprovalRestartProposal.sql, then this step.
-- A paired Trail stop whose handover is ended can only be sent again with the paired proposal, so the step refuses when
-- it would end one without it. The approval restart comes first because it tells each booker whose handover it ends to
-- ask for the places again. This step tells nobody: run before it, that sentence is missing from the bookers' notices.
-- For the crew nothing else changes. The step also has to work in a database without the restart, so it warns and does
-- not refuse.
-- Run it once, while Roam is still paused and the workers are drained. Nothing dates a grant:
-- run later, it would also end handovers made under the current rules. A second run changes nothing. There is no
-- rollback: the booker hands over again. Members removed and restored before 4343 are not asked again here; the restart asks them (D13-2).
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
  IF to_regclass('public.trail_mixed_recoveries') IS NOT NULL THEN
    IF EXISTS (SELECT FROM public.roam_trip_links l JOIN public.roam_delegations d ON d.link=l.id
        JOIN public.roam_core_jobs j ON j.link=l.id JOIN public.trail_mixed_recoveries m ON m.roam=j.operation
        WHERE l.receipt IS NULL AND l.retired_by_request IS NULL)
      AND NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('public.trail_mixed_register(uuid,uuid,uuid,jsonb)')
        AND position('roam=x.roam,roam_dispatch_digest=NULL' IN prosrc)>0) THEN
      RAISE EXCEPTION 'Install the paired reapproval before ending the handover of a paired stop';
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
  IF ended>0 AND to_regclass('public.roam_approval_restarts') IS NULL THEN
    RAISE WARNING 'roamApprovalRestartProposal.sql did not run before this step: the bookers of these reviews are not told to ask for the places again';
  END IF;
END
$handover$;
COMMIT;
