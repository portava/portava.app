BEGIN;
-- Capture uses the original checkout digest, under the same group funding lock as checkout.
CREATE FUNCTION public.trail_claim_fare_capture(actor uuid,target uuid,request_id uuid,p jsonb,plan jsonb,budgets jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE original text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104));
 SELECT g.checkout_digest INTO original FROM public.trail_fare_instructions g
 JOIN public.trail_fare_intent_links l ON l.instruction=g.id
 WHERE g.id=(p->>'instruction')::uuid AND g.payer=actor AND g.trip_id=target
 AND g.request_id=trail_claim_fare_capture.request_id AND l.processor='fake' AND g.claimed_at IS NOT NULL;
 IF original IS NULL THEN RETURN NULL; END IF;
 RETURN public.trail_claim_funded_fare(actor,target,request_id,p||jsonb_build_object('checkout_digest',original),plan,budgets);
END; $$;

CREATE TABLE public.trail_fare_credit_requests (
 instruction uuid NOT NULL REFERENCES public.trail_fare_instructions(id), credit text NOT NULL,
 amount_minor bigint NOT NULL CHECK(amount_minor>0), command_key text NOT NULL CONSTRAINT trail_fare_credit_requests_command_key_key UNIQUE, operation text, no_effect_event text,
 PRIMARY KEY(instruction,credit), CONSTRAINT trail_fare_credit_requests_instruction_operation_key UNIQUE(instruction,operation)
);
ALTER TABLE public.trail_fare_credit_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_fare_credit_requests FROM PUBLIC,anon,authenticated,service_role;
-- Serialize all credits against the original payer's capture. Pending requests
-- continue to consume capacity until matched to a posted processor movement.
CREATE FUNCTION public.trail_fare_credit(actor uuid,target uuid,request_id uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE g public.trail_fare_instructions; obs public.trail_fare_observations; prior public.trail_fare_credit_requests;
 due bigint:=(p->>'amount_minor')::bigint; used numeric; posted numeric;
BEGIN
 SELECT * INTO g FROM public.trail_fare_instructions f WHERE f.id=(p->>'instruction')::uuid AND f.payer=actor
 AND f.trip_id=target AND f.request_id=trail_fare_credit.request_id FOR UPDATE;
 IF NOT FOUND OR p->>'payer' IS DISTINCT FROM actor::text OR g.material#>>'{settlement,processor}' IS DISTINCT FROM 'fake'
 OR g.material#>>'{settlement,chargeModel}' IS DISTINCT FROM 'platform'
 OR (p->>'issuer',p->>'booking',p->>'native_receipt',p->'locator',p->>'currency') IS DISTINCT FROM
 (g.issuer,g.booking,g.native_receipt,g.material->'locator',g.material->>'currency')
 OR NOT coalesce(due BETWEEN 1 AND (g.material->>'amount_minor')::bigint AND length(p->>'credit') BETWEEN 1 AND 256,false)
 THEN RETURN NULL; END IF;
 SELECT * INTO prior FROM public.trail_fare_credit_requests r WHERE r.instruction=g.id AND r.credit=p->>'credit';
 IF FOUND AND p->>'mode'='read' THEN
  IF prior.amount_minor<>due OR prior.command_key IS DISTINCT FROM p->>'command_key' THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('state',CASE WHEN prior.no_effect_event IS NOT NULL THEN 'rejected' WHEN EXISTS(SELECT FROM public.trail_posted_fare_movements m
   WHERE m.instruction=g.id AND m.operation=prior.operation AND m.kind='refund' AND m.minor=prior.amount_minor)
   THEN 'confirmed' ELSE 'pending' END);
 END IF;
 IF FOUND THEN
  IF prior.amount_minor<>due OR prior.command_key IS DISTINCT FROM p->>'command_key' THEN RETURN NULL; END IF;
  IF p?'operation' THEN
   IF NOT coalesce(length(p->>'operation') BETWEEN 1 AND 200,false) OR
    (prior.operation IS NOT NULL AND prior.operation<>p->>'operation') THEN RETURN NULL; END IF;
   UPDATE public.trail_fare_credit_requests SET operation=p->>'operation' WHERE instruction=g.id AND credit=prior.credit;
  END IF;
  RETURN jsonb_build_object('reserved',true,'rejected',prior.no_effect_event IS NOT NULL,'operation',coalesce(prior.operation,p->>'operation'));
 END IF;
 IF p?'operation' OR NOT coalesce(p->>'command_key' ~ '^trail-fare-credit:[0-9a-f]{64}$',false) THEN RETURN NULL; END IF;
 SELECT * INTO obs FROM public.trail_fare_observations o WHERE o.instruction=g.id
 ORDER BY provider_time DESC,refunded DESC,captured DESC,state_rank DESC,capturable DESC,state DESC LIMIT 1;
 IF NOT FOUND OR obs.state<>'succeeded' THEN RETURN NULL; END IF;
 SELECT coalesce(sum(m.minor),0) INTO posted FROM public.trail_posted_fare_movements m WHERE m.instruction=g.id AND m.kind='refund';
 SELECT coalesce(sum(r.amount_minor),0) INTO used FROM public.trail_fare_credit_requests r WHERE r.instruction=g.id AND r.no_effect_event IS NULL
 AND NOT EXISTS(SELECT FROM public.trail_posted_fare_movements m WHERE m.instruction=g.id AND m.kind='refund'
 AND m.operation=r.operation AND m.minor=r.amount_minor);
 IF greatest(obs.refunded,posted)+used+due>obs.captured THEN RETURN NULL; END IF;
 IF p->>'mode'='read' THEN RETURN jsonb_build_object('state','available'); END IF;
 INSERT INTO public.trail_fare_credit_requests(instruction,credit,amount_minor,command_key) VALUES(g.id,p->>'credit',due,p->>'command_key');
 RETURN jsonb_build_object('reserved',true);
END; $$;
-- The verified event handler reads the processor's original idempotency key.
-- This also links a refund when the synchronous response never arrived.
CREATE FUNCTION public.trail_reconcile_fare_credit(instruction_id uuid,processor_id text,handle jsonb,p jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c public.trail_fare_credit_requests;
BEGIN
 IF processor_id<>'fake' OR public.trail_fare_posting_binding(instruction_id,processor_id,handle) IS NULL THEN RETURN false; END IF;
 PERFORM 1 FROM public.trail_fare_instructions g WHERE g.id=instruction_id AND g.material->>'currency'=p->>'currency' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO c FROM public.trail_fare_credit_requests r WHERE r.instruction=instruction_id AND r.command_key=p->>'command_key';
 IF NOT FOUND THEN RETURN true; END IF;
 IF (p->>'amount_minor')::bigint IS DISTINCT FROM c.amount_minor OR NOT coalesce(length(p->>'operation') BETWEEN 1 AND 200
 AND length(p->>'event') BETWEEN 1 AND 256 AND p->>'state' IN ('succeeded','failed','canceled','pending'),false)
 OR (c.operation IS NOT NULL AND c.operation<>p->>'operation') THEN RETURN false; END IF;
 IF p->>'state' IN ('failed','canceled') AND EXISTS(SELECT FROM public.trail_posted_fare_movements m
  WHERE m.instruction=instruction_id AND m.operation=p->>'operation') THEN RETURN false; END IF;
 IF c.no_effect_event IS NOT NULL AND p->>'state'='succeeded' THEN RETURN false; END IF;
 UPDATE public.trail_fare_credit_requests SET operation=p->>'operation',no_effect_event=coalesce(no_effect_event,
  CASE WHEN p->>'state' IN ('failed','canceled') THEN p->>'event' END) WHERE instruction=c.instruction AND credit=c.credit;
 RETURN true;
END; $$;
REVOKE ALL ON FUNCTION public.trail_reconcile_fare_credit(uuid,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_reconcile_fare_credit(uuid,text,jsonb,jsonb) TO service_role;

-- Keep pending requests visible in private history even when the carrier is offline.
CREATE OR REPLACE FUNCTION public.trail_fare_instruction(actor uuid,target uuid,request_id uuid,op text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb; enriched jsonb;
BEGIN
 IF op='claim' THEN RETURN '{"error":"group_reservation_required"}'; END IF;
 IF op NOT IN ('budget','page','history') THEN PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104)); END IF;
 result:=public.trail_fare_instruction_internal(actor,target,request_id,op,p);
 IF op IN ('history','page','budget') AND result?'instructions' THEN
  SELECT coalesce(jsonb_agg(x.row||jsonb_build_object('refund_pending_minor',(
   SELECT coalesce(sum(c.amount_minor),0) FROM public.trail_fare_credit_requests c
   WHERE c.instruction=(x.row->>'id')::uuid AND c.no_effect_event IS NULL AND NOT EXISTS(SELECT FROM public.trail_posted_fare_movements m
     WHERE m.instruction=c.instruction AND m.operation=c.operation AND m.kind='refund' AND m.minor=c.amount_minor)
   ),'refund_rejected_count',(SELECT count(*) FROM public.trail_fare_credit_requests c
     WHERE c.instruction=(x.row->>'id')::uuid AND c.no_effect_event IS NOT NULL),
    'refund_credited_minor',(SELECT coalesce(sum(c.amount_minor),0) FROM public.trail_fare_credit_requests c
     JOIN public.trail_posted_fare_movements m ON m.instruction=c.instruction AND m.operation=c.operation AND m.minor=c.amount_minor
     WHERE c.instruction=(x.row->>'id')::uuid AND m.kind='refund')) ORDER BY x.ord),'[]') INTO enriched
  FROM jsonb_array_elements(result->'instructions') WITH ORDINALITY x(row,ord);
  result:=jsonb_set(result,'{instructions}',enriched);
 END IF;
 RETURN result;
END; $$;
REVOKE ALL ON FUNCTION public.trail_claim_fare_capture(uuid,uuid,uuid,jsonb,jsonb,jsonb), public.trail_fare_credit(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_claim_fare_capture(uuid,uuid,uuid,jsonb,jsonb,jsonb), public.trail_fare_credit(uuid,uuid,uuid,jsonb) TO service_role;
COMMIT;
