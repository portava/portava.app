-- PROPOSAL, not a migration. No number is claimed; Codex owns numbering. It belongs after 4347.
--
-- A claimed capture may reach the processor at any later moment, also after the worker that claimed it is gone. The
-- claim is marked and a withdrawal is checked in one place, under the trip lock both already hold: a withdrawal is not
-- confirmed while that capture's outcome is unknown. Once it is on record (captured, or canceled) a withdrawal is
-- recorded as it is today. A desk release (request_void) is the way out while it is unknown: it cancels the payment at
-- the processor, so a late capture finds nothing to take. Instructions, observations and the journal are not rewritten.
--
-- Contract for the Trips check (trail_review_withdrawal.sql): trail_fare_instructions.capture_claimed_at is set by the
-- claim, before the processor is asked, and never cleared. The capture is settled when an observation of that
-- instruction has captured>0 or state='canceled', and at no other time.
--
-- The change is in trail_fare_instruction_internal because every claim and every withdrawal goes through it, also one
-- that was already running in an older caller when this was installed.
BEGIN;
-- The version before this leaves no trace of a capture claim, so a hold that could have one must be settled first:
-- capture it, or have the desk release it, and read it back. NOWAIT: never queue in front of the payments themselves.
LOCK TABLE public.trail_fare_instructions IN ACCESS EXCLUSIVE MODE NOWAIT;
DO $check$
DECLARE open_holds bigint;
BEGIN
 -- A capture is claimed only for a payment that was linked and seen held, so a hold that never got that far has none.
 SELECT count(*) INTO open_holds FROM public.trail_fare_instructions g WHERE g.claimed_at IS NOT NULL
  AND EXISTS(SELECT FROM public.trail_fare_observations o WHERE o.instruction=g.id AND o.state='requires_capture')
  AND NOT EXISTS(SELECT FROM public.trail_fare_observations o WHERE o.instruction=g.id AND (o.captured>0 OR o.state='canceled'));
 IF open_holds>0 THEN RAISE EXCEPTION 'Unresolved Trail fare claims: % held payment(s) may have a capture on its way', open_holds
  USING HINT='Stop the payment workers, then capture or release each held payment and read it back.'; END IF;
END $check$;
ALTER TABLE public.trail_fare_instructions ADD COLUMN IF NOT EXISTS capture_claimed_at timestamptz;

ALTER FUNCTION public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb) RENAME TO trail_fare_instruction_unfenced;
-- Its body names its own parameters by the function's name.
DO $rename$ BEGIN EXECUTE replace(pg_get_functiondef('public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb)'::regprocedure),
 'trail_fare_instruction_internal.','trail_fare_instruction_unfenced.'); END $rename$;
CREATE FUNCTION public.trail_fare_instruction_internal(actor uuid, target uuid, request_id uuid, op text, p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE result jsonb;
BEGIN
 IF op='withdraw' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104));
  IF EXISTS(SELECT FROM public.trail_fare_instructions g WHERE g.id=(p->>'instruction')::uuid AND g.trip_id=target
    AND g.request_id=trail_fare_instruction_internal.request_id AND g.payer=actor AND g.capture_claimed_at IS NOT NULL AND g.withdrawn_at IS NULL
    AND NOT EXISTS(SELECT FROM public.trail_fare_observations o WHERE o.instruction=g.id AND (o.captured>0 OR o.state='canceled')))
  THEN RETURN '{"error":"capture_started"}'; END IF;
 END IF;
 result:=public.trail_fare_instruction_unfenced(actor,target,request_id,op,p);
 -- Placing the hold makes the same claim before anything is held; only a capture has a hold to take.
 IF op='claim' AND NOT result?'error' THEN
  UPDATE public.trail_fare_instructions g SET capture_claimed_at=statement_timestamp() WHERE g.id=(result->>'id')::uuid AND g.capture_claimed_at IS NULL
   AND EXISTS(SELECT FROM public.trail_fare_observations o WHERE o.instruction=g.id AND o.state='requires_capture');
 END IF;
 RETURN result;
END; $function$;
REVOKE ALL ON FUNCTION public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
