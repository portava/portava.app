-- PROPOSAL, not a migration. No number is claimed; Codex owns numbering. It belongs after 4347.
--
-- A claimed capture may reach the processor at any later moment, also after the worker that claimed it is gone. Mark the
-- claim under the trip lock, take the same lock for a withdrawal, and do not confirm a withdrawal while that capture's
-- outcome is unknown. Once the outcome is on record (captured or canceled) a withdrawal is recorded as it is today.
-- A desk release (request_void) is the way out while it is unknown: it cancels the payment at the processor, so a late
-- capture finds nothing to take. Instructions, observations and the journal are not rewritten.
BEGIN;
ALTER TABLE public.trail_fare_instructions ADD COLUMN IF NOT EXISTS capture_claimed_at timestamptz;

CREATE OR REPLACE FUNCTION public.trail_claim_fare_capture(actor uuid, target uuid, request_id uuid, p jsonb, plan jsonb, budgets jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE original text; live boolean; result jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104));
 SELECT g.checkout_digest,EXISTS(SELECT FROM public.trail_fare_observations o WHERE o.instruction=g.id AND o.state='requires_capture')
 INTO original,live FROM public.trail_fare_instructions g
 JOIN public.trail_fare_intent_links l ON l.instruction=g.id
 WHERE g.id=(p->>'instruction')::uuid AND g.payer=actor AND g.trip_id=target
 AND g.request_id=trail_claim_fare_capture.request_id AND l.processor='fake' AND g.claimed_at IS NOT NULL;
 IF original IS NULL THEN RETURN NULL; END IF;
 result:=public.trail_claim_funded_fare(actor,target,request_id,p||jsonb_build_object('checkout_digest',original),plan,budgets);
 -- placing the hold makes the same claim before anything is held; only a capture has a hold to take
 IF live AND NOT result ? 'error' THEN
  UPDATE public.trail_fare_instructions SET capture_claimed_at=coalesce(capture_claimed_at,statement_timestamp()) WHERE id=(p->>'instruction')::uuid;
 END IF;
 RETURN result;
END; $function$;

ALTER FUNCTION public.trail_fare_instruction(uuid,uuid,uuid,text,jsonb) RENAME TO trail_fare_instruction_unfenced;
CREATE FUNCTION public.trail_fare_instruction(actor uuid, target uuid, request_id uuid, op text, p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
 IF op='withdraw' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104));
  IF EXISTS(SELECT FROM public.trail_fare_instructions g WHERE g.id=(p->>'instruction')::uuid AND g.trip_id=target
    AND g.request_id=trail_fare_instruction.request_id AND g.payer=actor AND g.capture_claimed_at IS NOT NULL AND g.withdrawn_at IS NULL
    AND NOT EXISTS(SELECT FROM public.trail_fare_observations o WHERE o.instruction=g.id AND (o.captured>0 OR o.state='canceled')))
  THEN RETURN '{"error":"capture_started"}'; END IF;
 END IF;
 RETURN public.trail_fare_instruction_unfenced(actor,target,request_id,op,p);
END; $function$;
REVOKE ALL ON FUNCTION public.trail_fare_instruction(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.trail_fare_instruction(uuid,uuid,uuid,text,jsonb) TO service_role;
COMMIT;
