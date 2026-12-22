BEGIN;
CREATE TABLE public.trail_posted_fare_movements(
 instruction uuid NOT NULL REFERENCES public.trail_fare_instructions(id),processor text NOT NULL,operation text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('capture','refund')),minor bigint NOT NULL CHECK(minor>0),currency text NOT NULL,journal_key text NOT NULL CHECK(length(journal_key)=64),
 PRIMARY KEY(instruction,operation)
);
ALTER TABLE public.trail_posted_fare_movements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_posted_fare_movements FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.trail_fare_posted(instruction_id uuid,processor_id text,handle jsonb,p jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF public.trail_fare_posting_binding(instruction_id,processor_id,handle) IS NULL THEN RETURN false;END IF;
 INSERT INTO public.trail_posted_fare_movements VALUES(instruction_id,processor_id,p->>'operation',p->>'kind',(p->>'minor')::bigint,p->>'currency',p->>'journal_key')
 ON CONFLICT DO NOTHING;
 RETURN EXISTS(SELECT FROM public.trail_posted_fare_movements m WHERE m.instruction=instruction_id AND m.operation=p->>'operation'
 AND (m.processor,m.kind,m.minor,m.currency,m.journal_key)=(processor_id,p->>'kind',(p->>'minor')::bigint,p->>'currency',p->>'journal_key'));
END; $$;
-- A native projection of this exact reviewed stop is already in the schedule.
-- Every unrelated private plan still contributes to personal feasibility.
CREATE OR REPLACE FUNCTION public.trail_person_calendar(r public.trail_itinerary_requests,actor uuid,f jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE excluded uuid[]:='{}'; lo bigint:=least((r.binding->>'ready')::bigint,(f->>'ready_at')::bigint);
 hi bigint:=greatest((r.binding->>'deadline')::bigint,(f->>'deadline')::bigint);
BEGIN
 IF EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.request=r.id) THEN
  SELECT coalesce(array_agg(i.id),'{}') INTO excluded FROM public.trail_mixed_recoveries m
  JOIN public.trail_itinerary_versions v ON v.id=m.version AND v.current
  JOIN public.trail_itinerary_quotes q ON q.id=v.quote AND q.current AND q.request=r.id
  JOIN public.rab_owner_operations a ON a.id=m.rab JOIN public.rent_buddy_bookings b ON b.id=a.booking_id
  JOIN public.roam_core_jobs j ON j.operation=m.roam JOIN public.roam_trip_links l ON l.id=j.link
  JOIN public.roam_occurrences o ON o.id=l.outing_id
  LEFT JOIN public.rab_trip_projections proj ON proj.offer_id=b.id AND proj.trip_id=r.trip AND proj.generation=a.generation AND proj.active
  JOIN public.trip_plan_items i ON i.trip_id=r.trip AND (i.id=l.stop_id OR (i.id=proj.plan_item_id AND i.source_type='rent_buddy' AND i.source_id::text=proj.request_id::text))
  JOIN LATERAL jsonb_array_elements(r.binding->'stops') s ON s->>'stop'=m.stop::text
  WHERE m.request=r.id AND m.trip=r.trip AND actor=ANY(l.people) AND r.viewer=m.organizer AND a.issuer=m.principal AND a.payer=m.organizer
  AND s->>'place'=o.venue::text AND i.starts_at=to_timestamp((s->>'start')::bigint) AND i.ends_at=i.starts_at+(s->>'duration')::numeric*interval '1 second';
 END IF;
 RETURN public.trip_group_calendar_for_person(r.trip,actor,lo,hi,excluded);
END; $$;
REVOKE ALL ON FUNCTION public.trail_person_calendar(public.trail_itinerary_requests,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_person_calendar(public.trail_itinerary_requests,uuid,jsonb) TO service_role;
CREATE FUNCTION public.trail_departure_facts(actor uuid,target uuid,request_id uuid,version_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE plan jsonb; node record; allocation jsonb; share record; x public.trail_mixed_recoveries; n jsonb; prior jsonb;
 all_booked boolean:=true; paid boolean:=true; current_fares jsonb:='[]'; invoice record; gen bigint; c text;
BEGIN
 plan:=public.trail_reviewed_job(actor,target,request_id,version_id);
 IF plan IS NULL THEN RETURN NULL;END IF;
 gen:=(plan->>'generation')::bigint;c:=plan#>>'{binding,currency}';
 FOR node IN SELECT s,ord FROM jsonb_array_elements(plan#>'{binding,stops}') WITH ORDINALITY a(s,ord) LOOP
  SELECT * INTO x FROM public.trail_mixed_recoveries f WHERE f.trip=target AND f.version=version_id AND f.generation=gen AND f.stop=(node.s->>'stop')::uuid;
  IF NOT FOUND THEN RETURN jsonb_build_object('booked',false,'funded',false); END IF;
  n:=public.trail_mixed_native(x);
  IF x.previous IS NOT NULL THEN
    SELECT public.trail_mixed_native(m) INTO prior FROM public.trail_mixed_recoveries m WHERE m.id=x.previous;
    all_booked:=all_booked AND coalesce((prior->>'rabReleased')::boolean AND (prior->>'roamReleased')::boolean,false);
  END IF;
  all_booked:=all_booked AND public.trail_replacement_approved(x) AND public.trail_mixed_matches(x,plan,n) AND coalesce((n->>'assigned')::boolean AND (n->>'admitted')::boolean,false);
  allocation:=plan->'allocations'->(node.ord::int-1);
  IF n IS NULL THEN RETURN jsonb_build_object('booked',false,'funded',false); END IF;
  IF (node.s->>'price')::bigint>0 THEN
   -- The native RAB booking pays one reviewed payer. A split service needs
   -- distinct native receipts before the whole stop can be called funded.
   paid:=paid AND allocation=jsonb_build_object(n->>'payer',(node.s->>'price')::bigint)
   AND EXISTS(SELECT FROM public.rent_buddy_booking_payments b WHERE b.booking_id=(n->>'booking')::uuid AND b.state='succeeded'
     AND b.currency=c AND b.amount_minor=(node.s->>'price')::bigint AND b.amount_captured_minor=b.amount_minor AND b.amount_refunded_minor=0);
  END IF;
 END LOOP;
 FOR node IN SELECT l,ord FROM jsonb_array_elements(plan->'legs') WITH ORDINALITY a(l,ord) LOOP
  allocation:=plan->'allocations'->(jsonb_array_length(plan#>'{binding,stops}')+node.ord::int-1);
  FOR share IN SELECT key::uuid payer,value::bigint amount FROM jsonb_each_text(allocation) WHERE value::bigint>0 LOOP
   SELECT g.id,g.issuer,g.booking,g.native_receipt,g.material INTO invoice FROM public.trail_fare_instructions g
   JOIN public.trail_fare_bookings b ON b.issuer=g.issuer AND b.booking=g.booking WHERE g.trip_id=target AND g.request_id=trail_departure_facts.request_id
   AND g.version_id=trail_departure_facts.version_id AND g.quote_id=(plan->>'quote')::uuid AND g.line_index=node.ord-1 AND g.payer=share.payer
   AND g.void_requested_at IS NULL AND b.cancellation_receipt IS NULL AND g.material->>'currency'=c
   AND (g.material->>'amount_minor')::bigint=share.amount AND g.material#>>'{locator,receipt}'=node.l->>'receipt'
   AND (SELECT sum(CASE WHEN m.kind='capture' THEN m.minor ELSE -m.minor END) FROM public.trail_posted_fare_movements m
     JOIN public.payment_transactions j ON j.scope='trail_fare' AND j.idempotency_key=m.journal_key AND j.cause_id=g.id::text
       AND j.subject_kind='trip' AND j.subject_id=target::text AND j.kind=m.kind AND j.original_amount_minor=m.minor AND j.currency=m.currency
     WHERE m.instruction=g.id AND m.currency=c)=share.amount;
   IF NOT FOUND THEN paid:=false; ELSE current_fares:=current_fares||jsonb_build_array(jsonb_build_object('payer',share.payer,'line',node.ord-1,
     'instruction',invoice.id,'issuer',invoice.issuer,'booking',invoice.booking,'receipt',invoice.native_receipt,'amount',share.amount));END IF;
  END LOOP;
 END LOOP;
 FOR share IN SELECT DISTINCT key::uuid payer FROM jsonb_array_elements(plan->'allocations') a,LATERAL jsonb_each_text(a) t WHERE t.value::bigint>0 LOOP
   paid:=paid AND EXISTS(SELECT FROM public.trail_party_funding f WHERE f.trip=target AND f.version=version_id AND f.generation=gen
     AND f.payer=share.payer AND f.currency=c AND f.closed_at IS NULL AND f.valid_until>extract(epoch FROM statement_timestamp()));
 END LOOP;
 RETURN jsonb_build_object('plan',plan,'booked',all_booked,'funded',coalesce(paid,false),'fares',current_fares);
END; $$;
REVOKE ALL ON FUNCTION public.trail_fare_posted(uuid,text,jsonb,jsonb),public.trail_departure_facts(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_fare_posted(uuid,text,jsonb,jsonb),public.trail_departure_facts(uuid,uuid,uuid,uuid) TO service_role;
COMMIT;
