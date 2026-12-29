-- A trip proposal can say until when it is open (trip_proposals.expires_at). public.trip_kernel_execute never read that:
-- a proposal whose time was over still took votes, and accepting it still changed the plan.
--
-- VOTE_ON_PROPOSAL and ACCEPT_PROPOSAL now refuse it with TRIP_PROPOSAL_NOT_PENDING, status and detail 'expired'. The
-- clock is read after the row is locked, so an answer that waited for the row does not count as being in time. Rejecting
-- stays possible: it changes nothing on the trip and puts the proposal away. The stored status stays 'pending' until then;
-- routes/tripDecisions.ts shows such a proposal as expired. What was accepted earlier stays accepted.
--
-- Two passages are added to the function and nothing else in it changes: lateAnswersMigrations.db.test.ts compares the
-- texts line by line. It refuses any other text than the one 4440 left. A second run changes nothing, but only while no
-- newer update of the same function is installed: after 4473 or 4474 it refuses the text it finds, and changes nothing
-- then either. Whoever installs the files again by hand leaves this one out. No row changes.
-- The earlier server works on with it: it knows this refusal already.
-- Rollback: db/rollback/2026-12-28-4471-trip-proposal-expiry-rollback.sql restores the function exactly. Applied nowhere.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $patch$
DECLARE
  installed text := (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.trip_kernel_execute(jsonb)'));
  body text;
  added constant text := $t$        -- 4471. A proposal is open until expires_at. The row is locked by now, so the clock is that of the answer.
        IF EXISTS (SELECT 1 FROM public.trip_proposals WHERE id = v_proposal_id AND expires_at <= clock_timestamp()) THEN
          RETURN jsonb_build_object('ok', false, 'reason', 'TRIP_PROPOSAL_NOT_PENDING',
            'status', 'expired', 'detail', 'expired', 'contract_version', 2);
        END IF;
$t$;
  place text;
BEGIN
  IF installed='dafba875fdaee757e9b22ee2a98b85dc' THEN RETURN; END IF; -- it has run already
  IF installed IS DISTINCT FROM '10e8ccc37e3ca0fd2748f5d1e16f8c11' THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4471): trip_kernel_execute is not the text this file knows (found %)',coalesce(installed,'none');
  END IF;
  body := pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);
  FOREACH place IN ARRAY ARRAY[
    -- the vote, before it is stored
    $t$        BEGIN
          INSERT INTO public.trip_proposal_votes (proposal_id, user_id, vote)
$t$,
    -- the acceptance, before its rule is asked
    $t$        -- §9.3. Under a counted rule the VOTE decides, not whoever issued
$t$] LOOP
    IF (length(body)-length(replace(body,place,'')))/length(place)<>1 THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4471): a passage of trip_kernel_execute is not there once';
    END IF;
    body := replace(body,place,added||place);
  END LOOP;
  EXECUTE body;
END
$patch$;
DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.trip_kernel_execute(jsonb)'::regprocedure)<>'dafba875fdaee757e9b22ee2a98b85dc' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4471): trip_kernel_execute was not written as expected';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.oid='public.trip_kernel_execute(jsonb)'::regprocedure AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4471): only the server may run the Trips kernel';
  END IF;
END
$post$;
COMMIT;
