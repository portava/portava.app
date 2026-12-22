BEGIN;
-- Keep the current itinerary owner and add the separately reviewed native booking
-- identity to each opted-in stop. Older stop material stays byte-equivalent.
CREATE OR REPLACE FUNCTION public.trail_itinerary_binding(target uuid,ctx uuid,plan_id uuid,layout_id uuid,crew uuid[],payers uuid[],t bigint,
 stop_attendees jsonb,leg_passengers jsonb) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH plan AS MATERIALIZED (SELECT public.trail_route_binding_material(target,ctx,plan_id,layout_id,crew,payers,t,stop_attendees,leg_passengers) b
 FROM public.trips tr WHERE tr.id=target AND tr.status::text IN ('draft','planning','upcoming','active'))
 SELECT jsonb_set(b,'{stops}',(SELECT jsonb_agg(CASE WHEN v.terms->'booking_service' IS NULL THEN s
 ELSE s||jsonb_build_object('booking_service',v.terms->'booking_service') END ORDER BY ord)
 FROM jsonb_array_elements(b->'stops') WITH ORDINALITY a(s,ord)
 LEFT JOIN public.discovery_menu_visits v ON v.kind='place' AND v.object_id=(s->>'place')::uuid
 AND v.revision=(s->>'source_revision')::bigint AND v.terms->'receipt'=s->'source_receipt'))
 FROM plan;
$$;
CREATE OR REPLACE FUNCTION public.trail_mixed_matches(x public.trail_mixed_recoveries,plan jsonb,n jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT coalesce((SELECT n->'currentTerms'='true' AND s->>'place'=n->>'place' AND (s->>'start')::numeric=(n->>'starts')::numeric
 AND (s->>'start')::numeric=(n->>'rabStarts')::numeric AND (s->>'start')::numeric+(s->>'duration')::numeric=(n->>'ends')::numeric
 AND (n->>'ends')::numeric=(n->>'rabEnds')::numeric AND (s->>'price')::bigint=(n->>'rabPrice')::bigint
 AND plan#>>'{binding,currency}'=n->>'currency' AND jsonb_array_length(n->'people')=(n->>'party')::int
 AND n->'people' @> attendees AND n->'people' <@ attendees
 FROM jsonb_array_elements(plan#>'{binding,stops}') WITH ORDINALITY t(s,ord)
 CROSS JOIN LATERAL (SELECT coalesce(plan#>'{binding,stop_attendees}'->(ord::int-1),plan->'attendees') attendees) g
 WHERE NOT (s?'booking_service') AND s->>'stop'=x.stop::text),false);
$$;
CREATE OR REPLACE FUNCTION public.trail_fare_context(actor uuid,target uuid,request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE r public.trail_itinerary_requests; q public.trail_itinerary_quotes; v public.trail_itinerary_versions;
 mine public.trail_itinerary_contributions; t bigint:=floor(extract(epoch FROM statement_timestamp())); deadline bigint;
 group_current boolean; version_digest text;
BEGIN
 SELECT * INTO r FROM public.trail_itinerary_requests x WHERE x.id=request_id AND x.trip=target AND actor=ANY(x.payers) FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"forbidden"}'; END IF;
 IF public.trail_request_current(r,t) IS NOT TRUE THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT * INTO q FROM public.trail_itinerary_quotes x WHERE x.request=r.id AND x.current;
 SELECT * INTO v FROM public.trail_itinerary_versions x WHERE x.quote=q.id AND x.current;
 SELECT * INTO mine FROM public.trail_itinerary_contributions x WHERE x.version=v.id AND x.person=actor;
 IF mine.person IS NULL THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT least((r.binding->>'until')::bigint,(r.binding->>'deadline')::bigint,
   (SELECT min((s->>'until')::bigint) FROM jsonb_array_elements(r.binding->'stops') s),
   (SELECT min((l->>'until')::bigint) FROM jsonb_array_elements(q.legs) l)) INTO deadline;
 IF deadline IS NULL OR deadline<=t THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT bool_and(coalesce(x.approved=v.generation,false) AND x.facts IS NOT NULL
   AND x.calendar IS NOT DISTINCT FROM public.trail_person_calendar(r,x.person,x.facts)) INTO group_current
 FROM public.trail_itinerary_contributions x WHERE x.version=v.id;
 version_digest:=encode(sha256(convert_to(jsonb_build_array('trail-review/1',r.trip,r.id,r.binding,q.id,q.legs,v.id,v.generation,v.allocations)::text,'UTF8')),'hex');
 RETURN jsonb_build_object('request',r.id,'version',v.id,'quote',q.id,'generation',v.generation,'revision',mine.revision,
   'can_authorize',coalesce(group_current,false),'valid_until',deadline,'lines',coalesce((
   SELECT jsonb_agg(jsonb_build_object('line',idx,'provider',leg->'provider','locator',jsonb_build_object(
     'trip',target,'request',r.id,'quote',q.id,'line',idx,'receipt',leg->'receipt'),
     'terms',terms,'shares',v.allocations->(jsonb_array_length(r.binding->'stops')+idx),'allocation',jsonb_build_object('trip_id',target,'revision_digest',version_digest,
     'payer',actor,'currency',leg->'currency','amount_minor',share,'quote_digest',
     encode(sha256(convert_to(terms::text,'UTF8')),'hex'))) ORDER BY idx)
   FROM jsonb_array_elements(q.legs) WITH ORDINALITY items(leg,ord)
   CROSS JOIN LATERAL (SELECT ord::int-1 idx,
    (v.allocations->(jsonb_array_length(r.binding->'stops')+ord::int-1)->>actor::text)::bigint share,
    jsonb_build_object('leg',leg,'passengers',coalesce(leg->'passengers',to_jsonb(r.attendees)),
     'origin_stop',r.binding->'origin_stop','return_stop',r.binding->'return_stop','origin',r.binding->'origin',
     'from_place',CASE WHEN leg->'from_stop'=r.binding->'origin_stop' THEN r.binding->'origin' ELSE
       (SELECT s->'place' FROM jsonb_array_elements(r.binding->'stops') s WHERE s->'stop'=leg->'from_stop') END,
     'to_place',CASE WHEN leg->'to_stop'=r.binding->'return_stop' THEN r.binding->'origin' ELSE
       (SELECT s->'place' FROM jsonb_array_elements(r.binding->'stops') s WHERE s->'stop'=leg->'to_stop') END) terms) bound
   WHERE share BETWEEN 1 AND 9000000000000000 AND (leg->>'fare')::numeric BETWEEN share AND 9000000000000000),'[]'::jsonb) || coalesce((
  SELECT jsonb_agg(jsonb_build_object('line',idx,'provider',s#>'{booking_service,issuer}',
   'locator',jsonb_build_object('trip',target,'request',r.id,'quote',q.id,'line',idx,'receipt',s->'source_receipt'),
   'terms',terms,'shares',v.allocations->(ord::int-1),'allocation',jsonb_build_object('trip_id',target,'revision_digest',version_digest,
    'payer',actor,'currency',r.binding->'currency','amount_minor',share,'quote_digest',encode(sha256(convert_to(terms::text,'UTF8')),'hex'))) ORDER BY ord)
  FROM jsonb_array_elements(r.binding->'stops') WITH ORDINALITY a(s,ord)
  CROSS JOIN LATERAL (SELECT jsonb_array_length(q.legs)+ord::int-1 idx,(v.allocations->(ord::int-1)->>actor::text)::bigint share,
    jsonb_build_object('service',s->'booking_service','stop',s->'stop','place',s->'place','start',s->'start',
     'end',(s->>'start')::bigint+(s->>'duration')::bigint,'currency',r.binding->'currency','price',s->'price',
     'passengers',coalesce(r.binding->'stop_attendees'->(ord::int-1),to_jsonb(r.attendees)),
     'source_revision',s->'source_revision','source_receipt',s->'source_receipt') terms) material
  WHERE s?'booking_service' AND share BETWEEN 1 AND 9000000000000000 AND (s->>'price')::numeric>=share
 ),'[]'::jsonb));
END; $$;
CREATE TABLE public.trail_service_observations(
 trip uuid NOT NULL,request uuid NOT NULL,version uuid NOT NULL,quote uuid NOT NULL,stop uuid NOT NULL,
 issuer text NOT NULL,occurrence text NOT NULL,booking text NOT NULL,receipt text NOT NULL,
 observed_at timestamptz NOT NULL DEFAULT statement_timestamp(),PRIMARY KEY(version,stop));
ALTER TABLE public.trail_service_observations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_service_observations FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.trail_observe_service(actor uuid,target uuid,request_id uuid,version_id uuid,p jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE plan jsonb; s jsonb; entry public.trail_service_observations;
BEGIN
 plan:=public.trail_reviewed_job(actor,target,request_id,version_id);
 IF plan IS NULL OR plan->'quote' IS DISTINCT FROM p->'quote' THEN RETURN false;END IF;
 SELECT value INTO s FROM jsonb_array_elements(plan#>'{binding,stops}') WHERE value->'stop'=p->'stop';
 IF s IS NULL OR NOT(s?'booking_service') OR s->'booking_service' IS DISTINCT FROM p->'service'
 OR s->'source_receipt' IS DISTINCT FROM p->'source_receipt' OR nullif(p->>'receipt','') IS NULL OR nullif(p->>'booking','') IS NULL THEN RETURN false;END IF;
 INSERT INTO public.trail_service_observations(trip,request,version,quote,stop,issuer,occurrence,booking,receipt)
 VALUES(target,request_id,version_id,(plan->>'quote')::uuid,(s->>'stop')::uuid,s#>>'{booking_service,issuer}',s#>>'{booking_service,occurrence}',p->>'booking',p->>'receipt')
 ON CONFLICT DO NOTHING;
 SELECT * INTO entry FROM public.trail_service_observations o WHERE o.version=version_id AND o.stop=(s->>'stop')::uuid;
 RETURN (entry.trip,entry.request,entry.quote,entry.issuer,entry.occurrence,entry.booking,entry.receipt) IS NOT DISTINCT FROM
 (target,request_id,(plan->>'quote')::uuid,s#>>'{booking_service,issuer}',s#>>'{booking_service,occurrence}',p->>'booking',p->>'receipt');
END; $$;
REVOKE ALL ON FUNCTION public.trail_observe_service(uuid,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_observe_service(uuid,uuid,uuid,uuid,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.trail_departure_facts(actor uuid,target uuid,request_id uuid,version_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE plan jsonb; node record; allocation jsonb; share record; x public.trail_mixed_recoveries; n jsonb; prior jsonb;
 all_booked boolean:=true; paid boolean:=true; current_fares jsonb:='[]'; invoice record; gen bigint; c text;
BEGIN
 plan:=public.trail_reviewed_job(actor,target,request_id,version_id);
 IF plan IS NULL THEN RETURN NULL;END IF;
 gen:=(plan->>'generation')::bigint;c:=plan#>>'{binding,currency}';
 FOR node IN SELECT s,ord FROM jsonb_array_elements(plan#>'{binding,stops}') WITH ORDINALITY a(s,ord) LOOP
  IF node.s?'booking_service' THEN
   -- Cancellation and substitution require independent evidence for the old service.
   IF EXISTS(SELECT FROM public.trail_itinerary_requests r JOIN public.trail_mixed_recoveries m ON m.request IN (r.previous,r.id)
     WHERE r.id=trail_departure_facts.request_id AND m.stop=(node.s->>'stop')::uuid AND
     coalesce((public.trail_mixed_native(m)->>'rabReleased')::boolean AND (public.trail_mixed_native(m)->>'roamReleased')::boolean,false) IS NOT TRUE)
   THEN all_booked:=false; END IF;
   CONTINUE;
  END IF;
  SELECT * INTO x FROM public.trail_mixed_recoveries f WHERE f.trip=target AND f.version=version_id AND f.generation=gen AND f.stop=(node.s->>'stop')::uuid;
  IF NOT FOUND THEN all_booked:=false;paid:=false;CONTINUE; END IF;
  n:=public.trail_mixed_native(x);
  IF x.previous IS NOT NULL THEN
    SELECT public.trail_mixed_native(m) INTO prior FROM public.trail_mixed_recoveries m WHERE m.id=x.previous;
    all_booked:=all_booked AND coalesce((prior->>'rabReleased')::boolean AND (prior->>'roamReleased')::boolean,false);
  END IF;
  all_booked:=all_booked AND public.trail_replacement_approved(x) AND public.trail_mixed_matches(x,plan,n) AND coalesce((n->>'assigned')::boolean AND (n->>'admitted')::boolean,false);
  allocation:=plan->'allocations'->(node.ord::int-1);
  IF n IS NULL THEN all_booked:=false;paid:=false;CONTINUE; END IF;
  IF (node.s->>'price')::bigint>0 THEN
   -- The native RAB booking pays one reviewed payer. A split service needs
   -- distinct native receipts before the whole stop can be called funded.
   paid:=paid AND allocation=jsonb_build_object(n->>'payer',(node.s->>'price')::bigint)
   AND EXISTS(SELECT FROM public.rent_buddy_booking_payments b WHERE b.booking_id=(n->>'booking')::uuid AND b.state='succeeded'
     AND b.currency=c AND b.amount_minor=(node.s->>'price')::bigint AND b.amount_captured_minor=b.amount_minor AND b.amount_refunded_minor=0);
  END IF;
 END LOOP;
 FOR node IN
  SELECT ord::int-1 line,l->>'receipt' receipt,plan->'allocations'->(jsonb_array_length(plan#>'{binding,stops}')+ord::int-1) shares
  FROM jsonb_array_elements(plan->'legs') WITH ORDINALITY a(l,ord)
  UNION ALL
  SELECT jsonb_array_length(plan->'legs')+ord::int-1,s->>'source_receipt',plan->'allocations'->(ord::int-1)
  FROM jsonb_array_elements(plan#>'{binding,stops}') WITH ORDINALITY a(s,ord) WHERE s?'booking_service'
 LOOP
  allocation:=node.shares;
  FOR share IN SELECT key::uuid payer,value::bigint amount FROM jsonb_each_text(allocation) WHERE value::bigint>0 LOOP
   SELECT g.id,g.issuer,g.booking,g.native_receipt,g.material INTO invoice FROM public.trail_fare_instructions g
   JOIN public.trail_fare_bookings b ON b.issuer=g.issuer AND b.booking=g.booking WHERE g.trip_id=target AND g.request_id=trail_departure_facts.request_id
   AND g.version_id=trail_departure_facts.version_id AND g.quote_id=(plan->>'quote')::uuid AND g.line_index=node.line AND g.payer=share.payer
   AND g.void_requested_at IS NULL AND b.cancellation_receipt IS NULL AND g.material->>'currency'=c
   AND (g.material->>'amount_minor')::bigint=share.amount AND g.material#>>'{locator,receipt}'=node.receipt
   AND (SELECT sum(CASE WHEN m.kind='capture' THEN m.minor ELSE -m.minor END) FROM public.trail_posted_fare_movements m
     JOIN public.payment_transactions j ON j.scope='trail_fare' AND j.idempotency_key=m.journal_key AND j.cause_id=g.id::text
       AND j.subject_kind='trip' AND j.subject_id=target::text AND j.kind=m.kind AND j.original_amount_minor=m.minor AND j.currency=m.currency
     WHERE m.instruction=g.id AND m.currency=c)=share.amount;
   IF NOT FOUND THEN paid:=false; ELSE current_fares:=current_fares||jsonb_build_array(jsonb_build_object('payer',share.payer,'line',node.line,
     'instruction',invoice.id,'issuer',invoice.issuer,'booking',invoice.booking,'receipt',invoice.native_receipt,'amount',share.amount));END IF;
  END LOOP;
 END LOOP;
 FOR share IN SELECT DISTINCT key::uuid payer FROM jsonb_array_elements(plan->'allocations') a,LATERAL jsonb_each_text(a) t WHERE t.value::bigint>0 LOOP
   paid:=paid AND EXISTS(SELECT FROM public.trail_party_funding f WHERE f.trip=target AND f.version=version_id AND f.generation=gen
     AND f.payer=share.payer AND f.currency=c AND f.closed_at IS NULL AND f.valid_until>extract(epoch FROM statement_timestamp()));
 END LOOP;
 RETURN jsonb_build_object('plan',plan,'booked',all_booked,'funded',coalesce(paid,false),'fares',current_fares);
END; $$;
COMMIT;
