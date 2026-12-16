BEGIN;
-- A processor dispute on a trail fare charge reaches Payments only by webhook.
-- Until now the webhook looked for disputes among Buddy payments alone, so a
-- disputed fare stayed creditable and refundable. Each delivery appends its
-- minimized state, with no reason code, evidence or raw webhook.
CREATE TABLE public.trail_fare_disputes (
 instruction uuid NOT NULL REFERENCES public.trail_fare_intent_links(instruction),
 processor text NOT NULL, dispute text NOT NULL CHECK(length(trim(dispute)) BETWEEN 1 AND 256),
 provider_time timestamptz NOT NULL, state_rank smallint NOT NULL CHECK(state_rank BETWEEN 0 AND 2),
 state text NOT NULL CHECK(state IN ('needs_response','under_review','won','lost')),
 amount_minor bigint NOT NULL CHECK(amount_minor>0), currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 PRIMARY KEY (processor,dispute,provider_time,state_rank,state,amount_minor,currency)
);
CREATE INDEX trail_fare_disputes_instruction ON public.trail_fare_disputes(instruction);
ALTER TABLE public.trail_fare_disputes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_fare_disputes FROM PUBLIC,anon,authenticated,service_role;

-- Bound to the instruction whose processor intent it names. Serialized with
-- funded claims on the same trip, which recheck each payer's budget snapshot.
-- NULL: no trail fare holds this intent, so the event belongs to another owner.
-- A lost dispute also names the fare's payer and trip, which Payments needs to
-- post the chargeback. The journal key is the dispute's, so one is posted.
CREATE FUNCTION public.trail_record_fare_dispute(provider text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE link public.trail_fare_intent_links; fare public.trail_fare_instructions; at timestamptz;
 claimed text:=p->>'state'; amount bigint; unit text:=p#>>'{amount,currency}';
BEGIN
 IF NOT coalesce(length(trim(provider)) BETWEEN 1 AND 128 AND length(trim(p->>'disputeRef')) BETWEEN 1 AND 256
   AND length(trim(p->>'intentRef')) BETWEEN 1 AND 256 AND claimed IN ('needs_response','under_review','won','lost')
   AND jsonb_typeof(p#>'{amount,amountMinor}')='number' AND p#>>'{amount,amountMinor}' ~ '^[1-9][0-9]{0,15}$'
   AND unit ~ '^[A-Z]{3}$' AND jsonb_typeof(p->'recipientRef') IN ('null','string')
   AND jsonb_typeof(p->'updatedAt')='string',false) THEN RETURN '{"error":"invalid"}'; END IF;
 BEGIN at:=(p->>'updatedAt')::timestamptz;
 EXCEPTION WHEN others THEN RETURN '{"error":"invalid"}'; END;
 amount:=(p#>>'{amount,amountMinor}')::bigint;
 SELECT * INTO link FROM public.trail_fare_intent_links l WHERE l.processor=provider AND l.intent=p->>'intentRef'
   AND l.recipient IS NOT DISTINCT FROM p->>'recipientRef';
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO fare FROM public.trail_fare_instructions g WHERE g.id=link.instruction;
 PERFORM pg_advisory_xact_lock(hashtextextended(fare.trip_id::text,4104));
 SELECT * INTO fare FROM public.trail_fare_instructions g WHERE g.id=link.instruction FOR UPDATE;
 IF fare.claimed_at IS NULL OR fare.material->>'currency' IS DISTINCT FROM unit
   OR amount>(fare.material->>'amount_minor')::bigint
   OR EXISTS(SELECT FROM public.trail_fare_disputes d WHERE d.processor=provider AND d.dispute=p->>'disputeRef'
     AND d.instruction<>link.instruction) THEN RETURN '{"error":"mismatch"}'; END IF;
 INSERT INTO public.trail_fare_disputes VALUES(link.instruction,provider,p->>'disputeRef',at,
   CASE claimed WHEN 'needs_response' THEN 0 WHEN 'under_review' THEN 1 ELSE 2 END,claimed,amount,unit) ON CONFLICT DO NOTHING;
 RETURN (SELECT jsonb_build_object('state',d.state,'amount_minor',d.amount_minor,'currency',d.currency,'at',d.provider_time)
   ||CASE WHEN d.state='lost' THEN jsonb_build_object('chargeback',jsonb_build_object('instruction',link.instruction,
     'payer',fare.payer,'trip',fare.trip_id)) ELSE '{}'::jsonb END
   FROM public.trail_fare_disputes d WHERE d.processor=provider AND d.dispute=p->>'disputeRef'
   ORDER BY d.state_rank DESC,(d.state='lost') DESC,d.provider_time DESC LIMIT 1);
END; $$;
REVOKE ALL ON FUNCTION public.trail_record_fare_dispute(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_record_fare_dispute(text,jsonb) TO service_role;

-- 4285's private history, budget and page rows, now with each charge's disputes.
-- The funded claim compares this budget snapshot under the trip lock, so a
-- dispute recorded after a payer's budget was read makes that claim stale.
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
     WHERE c.instruction=(x.row->>'id')::uuid AND m.kind='refund'),
    -- The current state of each dispute. A closed state is final, and lost outranks won.
    'disputes',(SELECT coalesce(jsonb_agg(jsonb_build_object('state',d.state,'amount_minor',d.amount_minor,'currency',d.currency,
     'at',d.provider_time) ORDER BY d.processor,d.dispute),'[]') FROM (SELECT DISTINCT ON (k.processor,k.dispute) k.*
     FROM public.trail_fare_disputes k WHERE k.instruction=(x.row->>'id')::uuid
     ORDER BY k.processor,k.dispute,k.state_rank DESC,(k.state='lost') DESC,k.provider_time DESC) d)) ORDER BY x.ord),'[]') INTO enriched
  FROM jsonb_array_elements(result->'instructions') WITH ORDINALITY x(row,ord);
  result:=jsonb_set(result,'{instructions}',enriched);
 END IF;
 RETURN result;
END; $$;
COMMIT;
