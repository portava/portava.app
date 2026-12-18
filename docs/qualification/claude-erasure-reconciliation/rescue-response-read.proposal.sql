-- PROPOSAL. Not numbered, not applied and not in the migrations folder. Codex
-- gives it a number if it is accepted.
--
-- 4306 keeps rab_rescue_responses private from every API role. Its rows refuse
-- to let a Buddy profile go, so a deletion has to know whether there is one. The
-- service role cannot read the table, so today no Buddy profile can be deleted.
-- It stops before the claim, with nothing erased.
--
-- This opens one column: which Buddy a reply belongs to. The offer, the proof,
-- the price and the answer stay private. The service role already bypasses row
-- security, so no policy is needed, and no other role gains anything.
--
-- Undo: REVOKE SELECT (buddy) ON public.rab_rescue_responses FROM service_role;
BEGIN;
GRANT SELECT (buddy) ON public.rab_rescue_responses TO service_role;
DO $$ BEGIN
  IF NOT has_column_privilege('service_role','public.rab_rescue_responses','buddy','SELECT')
    OR EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.rab_rescue_responses'::regclass AND attnum>0 AND NOT attisdropped AND attname<>'buddy'
      AND has_column_privilege('service_role',attrelid,attnum,'SELECT'))
    OR has_any_column_privilege('anon','public.rab_rescue_responses','SELECT') OR has_any_column_privilege('authenticated','public.rab_rescue_responses','SELECT')
  THEN RAISE EXCEPTION 'rab_rescue_responses must open exactly one column, to the service role alone'; END IF;
END $$;
COMMIT;
