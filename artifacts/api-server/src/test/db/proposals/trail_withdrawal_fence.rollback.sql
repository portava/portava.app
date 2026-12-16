-- PROPOSAL. Restores the functions as 4347 left them. The marks stay: they record claims that were made, nothing reads
-- them any more, and applying the proposal again picks them up.
BEGIN;
DROP FUNCTION public.trail_fare_instruction(uuid,uuid,uuid,text,jsonb);
ALTER FUNCTION public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb) RENAME TO trail_fare_instruction;
GRANT EXECUTE ON FUNCTION public.trail_fare_instruction(uuid,uuid,uuid,text,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.trail_claim_fare_capture(actor uuid, target uuid, request_id uuid, p jsonb, plan jsonb, budgets jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE original text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104));
 SELECT g.checkout_digest INTO original FROM public.trail_fare_instructions g
 JOIN public.trail_fare_intent_links l ON l.instruction=g.id
 WHERE g.id=(p->>'instruction')::uuid AND g.payer=actor AND g.trip_id=target
 AND g.request_id=trail_claim_fare_capture.request_id AND l.processor='fake' AND g.claimed_at IS NOT NULL;
 IF original IS NULL THEN RETURN NULL; END IF;
 RETURN public.trail_claim_funded_fare(actor,target,request_id,p||jsonb_build_object('checkout_digest',original),plan,budgets);
END; $function$;
COMMIT;
