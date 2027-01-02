-- PROPOSAL. Restores the function as 4347 left it. Refused while a claimed capture has no outcome: without the check
-- a withdrawal of that payment would be confirmed and the money could still be taken. The marks stay. They record
-- claims that were made, and nothing reads them any more.
-- What comes back is the version with the defect, for every capture claimed from then on. Keep the payment workers
-- stopped until it is decided what runs next.
BEGIN;
LOCK TABLE public.trail_fare_instructions IN ACCESS EXCLUSIVE MODE NOWAIT;
DO $check$
DECLARE claims bigint;
BEGIN
 SELECT count(*) INTO claims FROM public.trail_fare_instructions g WHERE g.capture_claimed_at IS NOT NULL
  AND NOT EXISTS(SELECT FROM public.trail_fare_observations o WHERE o.instruction=g.id AND (o.captured>0 OR o.state='canceled'));
 IF claims>0 THEN RAISE EXCEPTION 'Unresolved Trail fare claims: % capture(s) have no outcome on record', claims
  USING HINT='Stop the payment workers, then capture or release each claimed payment and read it back.'; END IF;
END $check$;
DROP FUNCTION public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb);
ALTER FUNCTION public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb) RENAME TO trail_fare_instruction_internal;
DO $rename$ BEGIN EXECUTE replace(pg_get_functiondef('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)'::regprocedure),
 'trail_fare_instruction_unfenced.','trail_fare_instruction_internal.'); END $rename$;
COMMIT;
