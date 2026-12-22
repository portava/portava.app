BEGIN;
-- A proposal decision alone never authorizes collection. Each positive payer share
-- may have one separate instruction for an independently verified native booking.
CREATE TABLE public.trail_fare_bookings (
 issuer text NOT NULL, booking text NOT NULL, binding jsonb NOT NULL, quote_id uuid NOT NULL, line_index integer NOT NULL,
 trip_id uuid NOT NULL, invoice jsonb NOT NULL, cancellation_receipt text,
 PRIMARY KEY (issuer,booking), CONSTRAINT trail_fare_bookings_quote_id_line_index_key UNIQUE (quote_id,line_index)
);
CREATE INDEX trail_fare_bookings_by_trip ON public.trail_fare_bookings(trip_id);
ALTER TABLE public.trail_fare_bookings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_fare_bookings FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE public.trail_fare_instructions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 -- Historical identifiers survive deletion of a staging request, quote or session.
 -- The locked authorization command validates the parent records before writing.
 request_id uuid NOT NULL, trip_id uuid NOT NULL, version_id uuid NOT NULL,
 quote_id uuid NOT NULL, line_index integer NOT NULL CHECK(line_index>=0),
 payer uuid NOT NULL, issuer text NOT NULL, booking text NOT NULL, native_receipt text NOT NULL,
 material jsonb NOT NULL, valid_until bigint NOT NULL,
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 withdrawn_at timestamptz, claimed_at timestamptz, checkout_digest text, void_receipt text, void_requested_at timestamptz,
 FOREIGN KEY (issuer,booking) REFERENCES public.trail_fare_bookings(issuer,booking),
 CONSTRAINT trail_fare_instructions_issuer_booking_payer_key UNIQUE(issuer,booking,payer)
);
CREATE INDEX trail_fare_payer_history ON public.trail_fare_instructions(payer,trip_id,created_at DESC,id DESC);
ALTER TABLE public.trail_fare_instructions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_fare_instructions FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE public.trail_fare_intent_links (
 instruction uuid PRIMARY KEY REFERENCES public.trail_fare_instructions(id), processor text NOT NULL, intent text NOT NULL,
 charge_model text NOT NULL CHECK(charge_model IN ('platform','direct','destination')), recipient text,
 linked_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
CREATE UNIQUE INDEX trail_fare_single_intent ON public.trail_fare_intent_links(processor,coalesce(recipient,''),intent);
ALTER TABLE public.trail_fare_intent_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_fare_intent_links FROM PUBLIC,anon,authenticated,service_role;

-- Append only minimized observations, with no card details, payer secrets or raw webhooks.
CREATE TABLE public.trail_fare_observations (
 instruction uuid NOT NULL REFERENCES public.trail_fare_intent_links(instruction),
 provider_time timestamptz NOT NULL, refunded bigint NOT NULL, captured bigint NOT NULL,
 state_rank smallint NOT NULL, capturable bigint NOT NULL, state text NOT NULL,
 PRIMARY KEY (instruction,provider_time,refunded,captured,state_rank,capturable,state)
);
ALTER TABLE public.trail_fare_observations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_fare_observations FROM PUBLIC,anon,authenticated,service_role;

-- An accepted carrier invoice can have multiple payers. Report only the actor's
-- native share when their own processor instruction has not yet been created.
CREATE FUNCTION public.trail_fare_unregistered_shares(actor uuid,target uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('provider',b.issuer,'booking',b.booking,'native_receipt',b.invoice->'receipt',
   'settlement',b.invoice->'settlement','quote_digest',b.invoice->'quote_digest','revision_digest',b.invoice->'revision_digest',
   'canceled',b.cancellation_receipt IS NOT NULL,'locator',b.invoice->'locator','version',b.invoice->'version','currency',b.invoice->'currency',
   'amount',(b.invoice->'shares'->>actor::text)::bigint) ORDER BY b.issuer,b.booking),'[]')
 FROM public.trail_fare_bookings b WHERE b.trip_id=target AND (b.invoice->'shares'->>actor::text)::bigint>0
 AND NOT EXISTS(SELECT FROM public.trail_fare_instructions g WHERE (g.issuer,g.booking,g.payer)=(b.issuer,b.booking,actor));
$$;
REVOKE ALL ON FUNCTION public.trail_fare_unregistered_shares(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_fare_unregistered_shares(uuid,uuid) TO service_role;

-- A fee-free carrier release fences future claims for the entire original booking.
-- Verify the exact native receipt and current payer's recorded share. Existing
-- processor holds and captures still require their own authoritative outcomes.
CREATE FUNCTION public.trail_record_fare_release(actor uuid,target uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.trail_fare_bookings; claim_exists boolean;
BEGIN
 SELECT * INTO b FROM public.trail_fare_bookings x WHERE x.issuer=p->>'issuer' AND x.booking=p->>'booking'
   AND x.trip_id=target AND (x.invoice->'shares'->>actor::text)::bigint>0 FOR UPDATE;
 IF NOT FOUND OR b.invoice->'locator' IS DISTINCT FROM p->'locator' OR b.invoice->'receipt' IS DISTINCT FROM p->'native_receipt'
   OR (p->>'state',p->>'billing',p->'retained_minor') IS DISTINCT FROM ('canceled','void_uncaptured','0'::jsonb)
   OR NOT coalesce(length(trim(p->>'void_receipt')) BETWEEN 1 AND 256,false)
   OR (b.cancellation_receipt IS NOT NULL AND b.cancellation_receipt<>p->>'void_receipt') THEN RETURN NULL; END IF;
 UPDATE public.trail_fare_bookings SET cancellation_receipt=p->>'void_receipt' WHERE issuer=b.issuer AND booking=b.booking AND cancellation_receipt IS NULL;
 SELECT EXISTS(SELECT FROM public.trail_fare_instructions g WHERE g.issuer=b.issuer AND g.booking=b.booking AND g.payer=actor
   AND g.claimed_at IS NOT NULL) INTO claim_exists;
 RETURN jsonb_build_object('unsubmitted',NOT claim_exists);
END; $$;
REVOKE ALL ON FUNCTION public.trail_record_fare_release(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_record_fare_release(uuid,uuid,jsonb) TO service_role;

-- A backend-only read. The maximum disclosure to an adapter is its own booking/quote locator.
CREATE FUNCTION public.trail_fare_context(actor uuid,target uuid,request_id uuid)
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
   WHERE share BETWEEN 1 AND 9000000000000000 AND (leg->>'fare')::numeric BETWEEN share AND 9000000000000000),'[]'::jsonb));
END; $$;
REVOKE ALL ON FUNCTION public.trail_fare_context(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_fare_context(uuid,uuid,uuid) TO service_role;

-- Backend-only planner input for the already approved group and one named payer.
-- The request's original planning session, quote, calendars and source grants must still be current.
CREATE FUNCTION public.trail_fare_plan(actor uuid,target uuid,request_id uuid,version_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT job FROM public.trail_itinerary_requests r
 JOIN public.event_menu_contexts c ON c.id=r.context_id AND c.viewer=r.viewer
 CROSS JOIN LATERAL public.ready_whole_trail(r.viewer,c.device_session,(r.binding->>'trail')::uuid,version_id,
   floor(extract(epoch FROM statement_timestamp()))::bigint,true,true) job
 WHERE r.trip=target AND r.id=request_id AND actor=ANY(r.payers) AND job->>'request'=r.id::text;
$$;
REVOKE ALL ON FUNCTION public.trail_fare_plan(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_fare_plan(uuid,uuid,uuid,uuid) TO service_role;

-- Only the backend can submit a previously verified owner binding. Request lock
-- serializes the decision with changes of quote, party, approvals and calendar edits.
CREATE FUNCTION public.trail_fare_instruction(actor uuid,target uuid,request_id uuid,op text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ctx jsonb; line jsonb; grant_row public.trail_fare_instructions; material jsonb; booking_binding jsonb;
BEGIN
 IF op IN ('history','page','budget','withdraw','request_void') THEN
  IF op IN ('withdraw','request_void') THEN
   SELECT * INTO grant_row FROM public.trail_fare_instructions g WHERE g.id=(p->>'instruction')::uuid
    AND g.trip_id=target AND g.request_id=trail_fare_instruction.request_id AND g.payer=actor FOR UPDATE;
   IF NOT FOUND THEN RETURN '{"error":"forbidden"}'; END IF;
   IF op='request_void' THEN
    IF p->>'issuer' IS DISTINCT FROM grant_row.issuer OR p->>'booking' IS DISTINCT FROM grant_row.booking
      OR p->>'native_receipt' IS DISTINCT FROM grant_row.native_receipt OR p->'locator' IS DISTINCT FROM grant_row.material->'locator'
      OR NOT coalesce(length(trim(p->>'void_receipt')) BETWEEN 1 AND 256,false)
      OR (grant_row.void_receipt IS NOT NULL AND grant_row.void_receipt<>p->>'void_receipt') THEN RETURN '{"error":"conflict"}'; END IF;
    UPDATE public.trail_fare_instructions SET void_receipt=p->>'void_receipt',void_requested_at=coalesce(void_requested_at,statement_timestamp())
     WHERE id=grant_row.id;
   END IF;
   UPDATE public.trail_fare_instructions SET withdrawn_at=coalesce(withdrawn_at,statement_timestamp()) WHERE id=grant_row.id;
  END IF;
  RETURN jsonb_build_object('native',CASE WHEN op='budget' THEN public.trail_fare_unregistered_shares(actor,target) END,
    'instructions',coalesce((SELECT jsonb_agg(jsonb_build_object(
    'id',g.id,'created_at',g.created_at,'request',g.request_id,'version',g.version_id,'quote',g.quote_id,'line',g.line_index,'provider',g.issuer,
    'amount',g.material->'amount_minor','currency',g.material->'currency','until',g.valid_until,'binding',g.material,'native_canceled',b.cancellation_receipt IS NOT NULL,
    'last_verified',(SELECT jsonb_build_object('at',o.provider_time,'captured',o.captured,'refunded',o.refunded,
      'capturable',o.capturable,'state',o.state) FROM public.trail_fare_observations o WHERE o.instruction=g.id
      ORDER BY o.provider_time DESC,o.refunded DESC,o.captured DESC,o.state_rank DESC,o.capturable DESC,o.state DESC LIMIT 1),
    'intent',CASE WHEN l.instruction IS NOT NULL THEN jsonb_build_object('processor',l.processor,'intentRef',l.intent,
    'recipientRef',l.recipient,'chargeModel',l.charge_model) END,'void_requested',g.void_requested_at IS NOT NULL,'withdrawn',g.withdrawn_at IS NOT NULL,'claimed',g.claimed_at IS NOT NULL) ORDER BY g.created_at DESC,g.id DESC)
    FROM (SELECT h.* FROM public.trail_fare_instructions h WHERE h.payer=actor AND h.trip_id=target AND
      (trail_fare_instruction.request_id IS NULL OR h.request_id=trail_fare_instruction.request_id)
      AND (op NOT IN ('withdraw','request_void') OR h.id=grant_row.id)
      AND (op<>'page' OR p->>'before' IS NULL OR (h.created_at,h.id)<((p->>'before')::timestamptz,(p->>'id')::uuid))
      ORDER BY h.created_at DESC,h.id DESC LIMIT CASE WHEN op='page' THEN 21 END) g
    JOIN public.trail_fare_bookings b ON b.issuer=g.issuer AND b.booking=g.booking
    LEFT JOIN public.trail_fare_intent_links l ON l.instruction=g.id),'[]'));
 END IF;
 IF op NOT IN ('observe','authorize','claim') THEN RETURN '{"error":"forbidden"}'; END IF;
 ctx:=public.trail_fare_context(actor,target,request_id);
 IF ctx ? 'error' THEN RETURN ctx; END IF;
 IF ctx->'can_authorize'<>'true' OR (ctx->'version',ctx->'quote',ctx->'generation',ctx->'revision') IS DISTINCT FROM
    (p->'version',p->'quote',p->'generation',p->'revision') THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT x INTO line FROM jsonb_array_elements(ctx->'lines') x WHERE x->'line'=p->'line';
 IF line IS NULL OR line->>'provider' IS DISTINCT FROM p->>'issuer' OR p->'allocation' IS DISTINCT FROM line->'allocation'
  OR NOT coalesce(length(trim(p->>'booking')) BETWEEN 1 AND 256 AND length(trim(p->>'receipt')) BETWEEN 1 AND 256,false)
  OR (p->>'until')::bigint IS NULL OR (p->>'until')::bigint>(ctx->>'valid_until')::bigint
  OR (p->>'until')::bigint<=floor(extract(epoch FROM statement_timestamp())) THEN RETURN '{"error":"conflict"}'; END IF;
 material:=(line->'allocation')||jsonb_build_object('effect_id',encode(sha256(convert_to(jsonb_build_array(p->'issuer',p->'booking')::text,'UTF8')),'hex'),
    'locator',line->'locator','native_amount_minor',line#>'{allocation,amount_minor}','settlement',p->'settlement','issuer',p->'issuer','booking',p->'booking','native_receipt',p->'receipt','line',p->'line','valid_until',p->'until');
 IF op IN ('observe','authorize') THEN
  booking_binding:=jsonb_build_array(target,request_id,ctx->'quote',ctx->'version',ctx->'generation',p->'line',
    line#>'{allocation,revision_digest}',line#>'{allocation,quote_digest}',p->'receipt',p->'settlement');
  INSERT INTO public.trail_fare_bookings(issuer,booking,binding,quote_id,line_index,trip_id,invoice)
    VALUES(p->>'issuer',p->>'booking',booking_binding,(ctx->>'quote')::uuid,(p->>'line')::integer,target,
      jsonb_build_object('receipt',p->'receipt','settlement',p->'settlement','shares',line->'shares','currency',line#>'{allocation,currency}',
        'quote_digest',line#>'{allocation,quote_digest}','revision_digest',line#>'{allocation,revision_digest}',
        'locator',line->'locator','version',ctx->'version'))
    ON CONFLICT DO NOTHING;
  IF NOT EXISTS(SELECT FROM public.trail_fare_bookings b WHERE b.issuer=p->>'issuer' AND b.booking=p->>'booking'
    AND b.binding=booking_binding AND b.cancellation_receipt IS NULL FOR UPDATE) THEN RETURN '{"error":"conflict"}'; END IF;
  IF op='observe' THEN RETURN '{"observed":true}'; END IF;
  INSERT INTO public.trail_fare_instructions(request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,valid_until)
    VALUES(request_id,target,(ctx->>'version')::uuid,(ctx->>'quote')::uuid,(p->>'line')::int,actor,p->>'issuer',p->>'booking',p->>'receipt',material,(p->>'until')::bigint)
    ON CONFLICT(issuer,booking,payer) DO NOTHING;
 END IF;
 IF op='claim' AND NOT EXISTS(SELECT FROM public.trail_fare_bookings b WHERE b.issuer=p->>'issuer' AND b.booking=p->>'booking'
   AND b.cancellation_receipt IS NULL FOR UPDATE) THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT * INTO grant_row FROM public.trail_fare_instructions g WHERE g.issuer=p->>'issuer' AND g.booking=p->>'booking' AND g.payer=actor FOR UPDATE;
 IF NOT FOUND OR grant_row.material<>material OR grant_row.request_id<>request_id OR grant_row.withdrawn_at IS NOT NULL
 THEN RETURN '{"error":"conflict"}'; END IF;
 IF op='claim' THEN
  IF grant_row.id IS DISTINCT FROM (p->>'instruction')::uuid THEN RETURN '{"error":"conflict"}'; END IF;
  IF NOT coalesce(p->>'checkout_digest' ~ '^[0-9a-f]{64}$',false)
    OR (grant_row.checkout_digest IS NOT NULL AND grant_row.checkout_digest<>p->>'checkout_digest') THEN RETURN '{"error":"conflict"}'; END IF;
  UPDATE public.trail_fare_instructions SET checkout_digest=p->>'checkout_digest',claimed_at=coalesce(claimed_at,statement_timestamp()) WHERE id=grant_row.id;
 END IF;
 RETURN jsonb_build_object('id',grant_row.id,'binding',grant_row.material,'claimed',op='claim' OR grant_row.claimed_at IS NOT NULL);
END; $$;
REVOKE ALL ON FUNCTION public.trail_fare_instruction(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_fare_instruction(uuid,uuid,uuid,text,jsonb) TO service_role;
-- A known outcome may arrive after withdrawal. Preserve it against the original
-- instruction, provided dispatch had already claimed that exact instruction.
CREATE FUNCTION public.trail_link_fare_intent(instruction_id uuid,provider text,handle jsonb,observed jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE captured bigint:=(observed->>'captured')::bigint; refunded bigint:=(observed->>'refunded')::bigint;
 held bigint:=(observed->>'capturable')::bigint; due bigint:=(observed->>'amountMinor')::bigint;
BEGIN
 IF NOT coalesce(refunded BETWEEN 0 AND captured AND captured BETWEEN 0 AND due AND held BETWEEN 0 AND due-captured
  AND (observed->>'rank')::integer BETWEEN 0 AND 5 AND (observed->>'at')::timestamptz IS NOT NULL
  AND observed->>'state' IN ('requires_payment_method','requires_confirmation','requires_action','processing','requires_capture','succeeded','canceled'),false)
 THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT FROM public.trail_fare_instructions g WHERE g.id=instruction_id AND g.claimed_at IS NOT NULL
  AND g.material->'currency'=observed->'currency' AND g.material->'amount_minor'=observed->'amountMinor'
  AND g.material#>>'{settlement,processor}'=provider AND g.material#>'{settlement,chargeModel}'=handle->'chargeModel'
  AND g.material#>'{settlement,recipientRef}'=handle->'recipientRef' FOR UPDATE)
   OR NOT coalesce(length(trim(provider)) BETWEEN 1 AND 128 AND length(trim(handle->>'intentRef')) BETWEEN 1 AND 256,false)
   OR NOT coalesce((handle->>'chargeModel'='platform' AND handle->>'recipientRef' IS NULL)
   OR (handle->>'chargeModel' IN ('direct','destination') AND length(trim(handle->>'recipientRef')) BETWEEN 1 AND 256),false)
   THEN RETURN NULL; END IF;
 INSERT INTO public.trail_fare_intent_links(instruction,processor,intent,charge_model,recipient)
 VALUES(instruction_id,provider,handle->>'intentRef',handle->>'chargeModel',handle->>'recipientRef') ON CONFLICT DO NOTHING;
 IF NOT EXISTS(SELECT FROM public.trail_fare_intent_links l WHERE l.instruction=instruction_id AND l.processor=provider AND l.intent=handle->>'intentRef'
  AND l.charge_model=handle->>'chargeModel' AND l.recipient IS NOT DISTINCT FROM handle->>'recipientRef') THEN RETURN NULL; END IF;
 INSERT INTO public.trail_fare_observations VALUES(instruction_id,(observed->>'at')::timestamptz,refunded,captured,
   (observed->>'rank')::smallint,held,observed->>'state') ON CONFLICT DO NOTHING;
 RETURN (SELECT jsonb_build_object('at',o.provider_time,'captured',o.captured,'refunded',o.refunded,'capturable',o.capturable,'state',o.state)
   FROM public.trail_fare_observations o WHERE o.instruction=instruction_id
   ORDER BY o.provider_time DESC,o.refunded DESC,o.captured DESC,o.state_rank DESC,o.capturable DESC,o.state DESC LIMIT 1);
END; $$;
REVOKE ALL ON FUNCTION public.trail_link_fare_intent(uuid,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_link_fare_intent(uuid,text,jsonb,jsonb) TO service_role;
COMMIT;
