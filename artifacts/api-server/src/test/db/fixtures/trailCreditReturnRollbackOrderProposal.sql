-- PROPOSAL for review: text for two existing scripts. The reviewed files are not edited. Whoever gives trailCreditReturnProposal.sql a
-- number puts it in the place of "the automatic return of credits", and renews the recorded checksums in the same commit.
--
-- 4395's rollback drops what the new functions read, and PostgreSQL does not object. No money moves wrongly then: the sweep finds that
-- something is missing and looks at nothing. But the new functions and triggers stay behind, and 4395's rollback is not complete.
-- @@ 2026-12-18-4395-trail-payment-cancellation-rollback.sql
-- Right after its BEGIN.
DO $order$ BEGIN
  IF to_regprocedure('public.trail_fare_due_looks(integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'Roll back the automatic return of credits before 4395'
      USING HINT = 'Before that, let it send what is on its way: afterwards a credit goes back only if its payer asks for it.'; END IF;
END $order$;
-- @@ preflight.sql
-- Right before its last \echo, so that it names money that still has to go back, 4411 and 4403 first.
DO $order$ BEGIN
  IF to_regprocedure('public.trail_fare_due_looks(integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'Not ready: the automatic return of credits is installed and has to be rolled back before 4395'; END IF;
END $order$;
