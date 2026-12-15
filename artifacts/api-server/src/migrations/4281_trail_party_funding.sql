BEGIN;
-- One reservation for the complete approved allocation. Each member's native
-- obligations already count against their trip budget. Reserve the uncovered part.
CREATE TABLE public.trail_party_funding (
 trip uuid NOT NULL, request uuid NOT NULL, version uuid NOT NULL, generation bigint NOT NULL,
 payer uuid NOT NULL, currency text NOT NULL, planned bigint NOT NULL CHECK(planned>=0),
 valid_until bigint NOT NULL,closed_at timestamptz, uncovered bigint NOT NULL CHECK(uncovered BETWEEN 0 AND planned),
 PRIMARY KEY(trip,version,generation,payer)
);
CREATE INDEX trail_party_funding_payer ON public.trail_party_funding(trip,payer,currency);
ALTER TABLE public.trail_party_funding ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_party_funding FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE public.trail_party_funding_releases (
 trip uuid NOT NULL,version uuid NOT NULL,generation bigint NOT NULL,payer uuid NOT NULL,currency text NOT NULL,
 planned bigint NOT NULL,uncovered bigint NOT NULL,released_at timestamptz NOT NULL
);
ALTER TABLE public.trail_party_funding_releases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_party_funding_releases FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.trail_funding_release_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 INSERT INTO public.trail_party_funding_releases VALUES(OLD.trip,OLD.version,OLD.generation,OLD.payer,OLD.currency,OLD.planned,OLD.uncovered,NEW.closed_at);
 RETURN NEW;
END; $$;
CREATE TRIGGER trail_funding_release_history AFTER UPDATE OF closed_at ON public.trail_party_funding FOR EACH ROW
 WHEN (OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL) EXECUTE FUNCTION public.trail_funding_release_history();
CREATE FUNCTION public.trail_funding_withdrawn() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE public.trail_party_funding SET closed_at=clock_timestamp() WHERE version=OLD.version AND generation=OLD.approved AND closed_at IS NULL;
 RETURN NEW;
END; $$;
CREATE TRIGGER trail_funding_withdrawn AFTER UPDATE OF approved ON public.trail_itinerary_contributions FOR EACH ROW
 WHEN (OLD.approved IS NOT NULL AND OLD.approved IS DISTINCT FROM NEW.approved) EXECUTE FUNCTION public.trail_funding_withdrawn();
REVOKE ALL ON FUNCTION public.trail_funding_release_history(),public.trail_funding_withdrawn() FROM PUBLIC,anon,authenticated,service_role;
-- The mixed native-owner migration extends this read without changing the reservation contract.
CREATE FUNCTION public.trail_service_evidence(actor uuid,target uuid,version_id uuid,generation_id bigint,c text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$ SELECT '{"known":"0","selected":"0"}'::jsonb $$;
REVOKE ALL ON FUNCTION public.trail_service_evidence(uuid,uuid,uuid,bigint,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_service_evidence(uuid,uuid,uuid,bigint,text) TO service_role;
CREATE FUNCTION public.trail_other_reservations(actor uuid,target uuid,version_id uuid,generation_id bigint,c text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT coalesce(sum(f.uncovered),0)::text FROM public.trail_party_funding f JOIN public.trail_itinerary_versions v ON v.id=f.version
 JOIN public.trail_itinerary_quotes q ON q.id=v.quote JOIN public.trail_itinerary_requests r ON r.id=q.request
 WHERE f.trip=target AND f.payer=actor AND f.currency=c AND f.closed_at IS NULL AND v.current AND q.current AND r.active
 AND v.generation=f.generation AND (r.binding->>'until')::bigint>extract(epoch FROM statement_timestamp())
 AND f.valid_until>extract(epoch FROM statement_timestamp()) AND (f.version,f.generation) IS DISTINCT FROM (version_id,generation_id);
$$;
REVOKE ALL ON FUNCTION public.trail_other_reservations(uuid,uuid,uuid,bigint,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_other_reservations(uuid,uuid,uuid,bigint,text) TO service_role;
CREATE FUNCTION public.trail_fare_posting_binding(instruction_id uuid,processor_id text,handle jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('payer',g.payer,'trip',g.trip_id) FROM public.trail_fare_intent_links l
 JOIN public.trail_fare_instructions g ON g.id=l.instruction WHERE l.instruction=instruction_id AND l.processor=processor_id
 AND l.intent=handle->>'intentRef' AND l.charge_model=handle->>'chargeModel'
 AND l.recipient IS NOT DISTINCT FROM handle->>'recipientRef';
$$;

ALTER FUNCTION public.trail_fare_instruction(uuid,uuid,uuid,text,jsonb) RENAME TO trail_fare_instruction_internal;
-- Preserve the original parameter qualification after the function rename.
DO $migration$ BEGIN
 EXECUTE replace(pg_get_functiondef('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)'::regprocedure),
 'trail_fare_instruction.request_id','trail_fare_instruction_internal.request_id');
END $migration$;
REVOKE ALL ON FUNCTION public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.trail_fare_instruction(actor uuid,target uuid,request_id uuid,op text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF op='claim' THEN RETURN '{"error":"group_reservation_required"}';END IF;
 IF op NOT IN ('budget','page','history') THEN PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104)); END IF;
 RETURN public.trail_fare_instruction_internal(actor,target,request_id,op,p);
END; $$;
REVOKE ALL ON FUNCTION public.trail_fare_instruction(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_fare_instruction(uuid,uuid,uuid,text,jsonb) TO service_role;
CREATE FUNCTION public.trail_claim_funded_fare(actor uuid,target uuid,request_id uuid,p jsonb,plan jsonb,budgets jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v uuid:=(p->>'version')::uuid; gen bigint:=(p->>'generation')::bigint;
 member record; b jsonb; mine jsonb; other numeric; result jsonb; approved uuid[]; c text; expires bigint;
BEGIN
 -- Claims sharing a trip budget serialize even when they concern different requests.
 PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104));
 PERFORM 1 FROM public.trail_itinerary_requests WHERE id=request_id FOR UPDATE;
 IF public.trail_fare_plan(actor,target,request_id,v) IS DISTINCT FROM plan OR plan->'generation' IS DISTINCT FROM p->'generation'
   OR jsonb_typeof(budgets) IS DISTINCT FROM 'object' THEN RETURN '{"error":"stale"}'; END IF;
 -- A superseded generation cannot dispatch again. Its already submitted
 -- obligations remain in the native and processor histories.
 UPDATE public.trail_party_funding f SET closed_at=statement_timestamp() WHERE f.trip=target AND f.closed_at IS NULL
 AND (f.valid_until<=extract(epoch FROM statement_timestamp()) OR NOT EXISTS(SELECT FROM public.trail_itinerary_versions v2 JOIN public.trail_itinerary_quotes q2 ON q2.id=v2.quote
 JOIN public.trail_itinerary_requests r2 ON r2.id=q2.request WHERE v2.id=f.version AND v2.generation=f.generation AND v2.current AND q2.current AND r2.active
 AND (r2.binding->>'until')::bigint>extract(epoch FROM statement_timestamp())));
 SELECT least((plan#>>'{binding,until}')::bigint,(plan#>>'{binding,deadline}')::bigint,
 (SELECT min((s->>'until')::bigint) FROM jsonb_array_elements(plan#>'{binding,stops}') s),
 (SELECT min((l->>'until')::bigint) FROM jsonb_array_elements(plan->'legs') l)) INTO expires;
 IF expires IS NULL OR expires<=extract(epoch FROM statement_timestamp()) THEN RETURN '{"error":"stale"}';END IF;
 FOR member IN SELECT x.key::uuid AS payer,sum(x.value::bigint) AS cost FROM jsonb_array_elements(plan->'allocations') a,
   LATERAL jsonb_each_text(a) x WHERE x.value::bigint>0 GROUP BY x.key ORDER BY x.key LOOP
   b:=budgets->member.payer::text;
   mine:=public.trail_review_action(member.payer,NULL,target,request_id,'read','{}');
   c:=mine->>'currency';
   IF b IS NULL OR mine->'payment_approved' IS DISTINCT FROM 'true'::jsonb OR mine->'version' IS DISTINCT FROM p->'version'
    OR mine->'generation' IS DISTINCT FROM p->'generation' OR (mine->>'my_amount')::bigint IS DISTINCT FROM member.cost
    OR b->'service' IS DISTINCT FROM public.trail_service_evidence(member.payer,target,v,gen,c)
    OR b->'snapshot' IS DISTINCT FROM public.trail_fare_instruction(member.payer,target,NULL,'budget','{}')
    OR b->>'currency' IS DISTINCT FROM c OR (b->>'extra')::bigint NOT BETWEEN 0 AND member.cost
    OR b->>'extra' IS NULL OR b->>'remaining' IS NULL THEN RETURN '{"error":"stale"}'; END IF;
   SELECT coalesce(sum(f.uncovered),0) INTO other FROM public.trail_party_funding f
     WHERE f.trip=target AND f.closed_at IS NULL AND f.payer=member.payer AND f.currency=c AND (f.version,f.generation)<>(v,gen);
   IF (b->>'remaining')::numeric < other THEN RETURN '{"error":"budget"}'; END IF;
   approved:=array_append(approved,member.payer);
 END LOOP;
 IF NOT coalesce(actor=ANY(approved),false) THEN RETURN '{"error":"forbidden"}'; END IF;
 IF public.trail_fare_plan(actor,target,request_id,v) IS DISTINCT FROM plan THEN RETURN '{"error":"stale"}'; END IF;
 IF p?'instruction' THEN
  result:=public.trail_fare_instruction_internal(actor,target,request_id,'claim',p);
  IF result->>'id' IS DISTINCT FROM p->>'instruction' THEN RETURN '{"error":"conflict"}'; END IF;
 ELSE result:=jsonb_build_object('reserved',true,'version',v,'generation',gen); END IF;
 INSERT INTO public.trail_party_funding(trip,request,version,generation,payer,currency,planned,valid_until,uncovered)
 SELECT target,request_id,v,gen,k,c,(SELECT sum((a->>k::text)::bigint) FROM jsonb_array_elements(plan->'allocations') a),
   expires,(budgets->k::text->>'extra')::bigint FROM unnest(approved) k
 ON CONFLICT(trip,version,generation,payer) DO UPDATE SET uncovered=excluded.uncovered,closed_at=NULL;
 RETURN result;
END; $$;
REVOKE ALL ON FUNCTION public.trail_claim_funded_fare(uuid,uuid,uuid,jsonb,jsonb,jsonb),public.trail_fare_posting_binding(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_claim_funded_fare(uuid,uuid,uuid,jsonb,jsonb,jsonb),public.trail_fare_posting_binding(uuid,text,jsonb) TO service_role;
COMMIT;
