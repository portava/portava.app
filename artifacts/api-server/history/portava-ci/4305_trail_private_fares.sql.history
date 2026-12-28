BEGIN;
-- The quote command is immutable. Both directions retain distinct, stable invoice lines
-- across contribution edits, retries and version changes; group lines occupy 0..303.
ALTER TABLE public.route_plan_completed_quotes ADD COLUMN private_fare_sequence integer GENERATED ALWAYS AS IDENTITY (MAXVALUE 1000000000);
CREATE OR REPLACE FUNCTION public.trail_private_walks(person uuid,target uuid,unit text)
RETURNS TABLE(walk jsonb) LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH clock AS (SELECT floor(extract(epoch FROM statement_timestamp()))::bigint t)
 SELECT jsonb_build_object('key',d.command_id::text||':'||p.direction,'from',a.id,'to',b.id,
  'from_name',a.name,'to_name',b.name,'seconds',(p.leg->>'seconds')::int,
  'walking',p.leg->'walking_meters','depart_from',p.leg->'depart_from','depart_until',p.leg->'depart_until','access',coalesce(p.leg->'access','{}'::jsonb),
  'observed',(p.leg->>'observed_s')::bigint,'until',least(c.ends_s,c.until_s,q.until_s,(p.leg->>'until_s')::bigint))
 || CASE WHEN (p.leg->>'fare_minor')::bigint>0 THEN jsonb_build_object(
   'fare',(p.leg->>'fare_minor')::bigint,'currency',unit,'mode',p.leg->'mode','provider',p.leg->'provider','receipt',p.leg->'receipt',
   'from_stop',p.leg->'from_stop','to_stop',p.leg->'to_stop','passengers',jsonb_build_array(person),'payer',person,
   'line',1000+2*d.private_fare_sequence+CASE WHEN p.direction='inbound' THEN 1 ELSE 0 END) ELSE '{}'::jsonb END
 FROM public.event_menu_contexts c JOIN public.event_menu_route_terms q ON q.context_id=c.id
 JOIN public.route_plan_completed_quotes d ON d.plan_id=q.quote_plan AND d.binding->>'context'=c.id::text
 AND d.binding->>'place'=q.place_id::text AND d.terms->>'receipt'=q.receipt
 AND (d.binding->>'plan_revision')::timestamptz=q.plan_updated_at
 AND (d.binding->>'origin_stop')::uuid=q.origin_stop AND (d.binding->>'visit_stop')::uuid=q.visit_stop
 AND (d.binding->>'origin_revision')::timestamptz=q.origin_revision AND (d.binding->>'visit_revision')::timestamptz=q.visit_revision
 AND least((d.terms->'outbound'->>'observed_s')::bigint,(d.terms->'inbound'->>'observed_s')::bigint)=q.observed_s
 AND (d.terms->'outbound'->>'seconds')::int=q.out_seconds AND (d.terms->'inbound'->>'seconds')::int=q.return_seconds
 AND (d.terms->'outbound'->>'fare_minor')::bigint+(d.terms->'inbound'->>'fare_minor')::bigint=q.cost_minor
 JOIN public.route_plan_quote_requests req ON req.id::text=d.terms->>'request' AND req.binding=d.binding
 CROSS JOIN clock CROSS JOIN LATERAL (VALUES ('outbound',d.terms->'outbound',c.origin,q.place_id),
  ('inbound',d.terms->'inbound',q.place_id,c.origin)) p(direction,leg,src,dst)
 JOIN public.places a ON a.id=p.src JOIN public.places b ON b.id=p.dst
 WHERE c.viewer=person AND c.trip=target AND c.surface='trip_planning' AND c.party=1 AND c.currency=unit
 AND c.observed_s<=t AND least(c.ends_s,c.until_s,q.until_s)>t
 AND a.status='active' AND b.status='active' AND a.merged_into_place_id IS NULL AND b.merged_into_place_id IS NULL
 AND public.canonical_place_is_visible(a.id) AND public.canonical_place_is_visible(b.id)
 AND NOT EXISTS(SELECT FROM public.hidden_gems g WHERE public.roam_gem_place_key(g) IN (a.id,b.id) AND g.sensitivity_level IS DISTINCT FROM 'public')
 AND EXISTS(SELECT FROM public.event_menu_quoted_routes(c) current WHERE current.place_id=q.place_id)
 AND p.leg->>'walking_meters' IS NOT NULL AND (p.leg->>'depart_from')::bigint<(p.leg->>'depart_until')::bigint
 AND ((p.leg->>'mode'='walk' AND p.leg->>'fare_minor'='0') OR
  ((p.leg->>'fare_minor')::bigint>0 AND length(p.leg->>'provider')>0 AND length(p.leg->>'receipt')>0)) AND p.leg->>'party'='1' AND p.leg->>'currency'=unit
 AND p.leg->'is_approximated'='false' AND (p.leg->>'seconds')::int>0 AND (p.leg->>'observed_s')::bigint<=t;
$$;
CREATE OR REPLACE FUNCTION public.trail_person_calendar(r public.trail_itinerary_requests,actor uuid,f jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.trail_person_calendar_base(r,actor,f) || CASE WHEN jsonb_array_length(coalesce(f->'private_walks','[]'))>0
 THEN jsonb_build_object('private_walks',coalesce((SELECT jsonb_agg(walk ORDER BY walk->>'key') FROM public.trail_private_walks(actor,r.trip,r.binding->>'currency')
  WHERE f->'private_walks' ? (walk->>'key') AND (NOT walk?'fare' OR actor=ANY(r.payers) AND actor=ANY(r.attendees))),'[]'::jsonb)) ELSE '{}'::jsonb END;
$$;
CREATE OR REPLACE FUNCTION public.trail_review_detail(actor uuid,device uuid,target uuid,request_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH detail AS MATERIALIZED (SELECT public.trail_review_detail_base(actor,device,target,request_id) v)
 SELECT CASE WHEN v->>'scope'='whole_trail' AND (v->>'attending')::boolean THEN
 v||jsonb_build_object('private_walk_options',coalesce((SELECT jsonb_agg(walk ORDER BY walk->>'key')
 FROM public.trail_private_walks(actor,target,v->>'currency') WHERE NOT walk?'fare' OR v->'paying'='true'),'[]'::jsonb)) ELSE v END FROM detail;
$$;

CREATE FUNCTION public.trail_private_fares(version_id uuid)
RETURNS TABLE(person uuid,leg jsonb,shares jsonb,terms jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT x.person,w,jsonb_build_object(x.person,w->'fare'),jsonb_build_object('from_place',w->'from','to_place',w->'to',
 'leg',w,'passengers',jsonb_build_array(x.person),'firm_return',least((x.facts->>'deadline')::bigint,(r.binding->>'deadline')::bigint))
 FROM public.trail_itinerary_contributions x JOIN public.trail_itinerary_versions v ON v.id=x.version
 JOIN public.trail_itinerary_quotes q ON q.id=v.quote JOIN public.trail_itinerary_requests r ON r.id=q.request
 CROSS JOIN LATERAL jsonb_array_elements(x.calendar->'private_walks') w
 WHERE x.version=version_id AND x.person=ANY(r.payers) AND x.person=ANY(r.attendees) AND w?'fare'
 AND x.facts->'private_walks' ? (w->>'key') AND w->>'payer'=x.person::text;
$$;
REVOKE ALL ON FUNCTION public.trail_private_fares(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_private_fares(uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.trail_review_action_4097(actor uuid,device uuid,target uuid,request_id uuid,op text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE r public.trail_itinerary_requests; q public.trail_itinerary_quotes; v public.trail_itinerary_versions; old uuid;
 mine public.trail_itinerary_contributions; charges jsonb; split jsonb; costs jsonb; idx int:=0; amount numeric;
 t bigint:=floor(extract(epoch FROM statement_timestamp())); conflict jsonb:='{"error":"conflict"}';
 attendance_ok boolean; payment_ok boolean; is_attendee boolean; is_payer boolean;
BEGIN
 SELECT * INTO r FROM public.trail_itinerary_requests WHERE id=request_id AND trip=target AND actor=ANY(attendees||payers) FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"forbidden"}'; END IF;
 SELECT * INTO q FROM public.trail_itinerary_quotes WHERE request=r.id AND current;
 SELECT * INTO v FROM public.trail_itinerary_versions WHERE quote=q.id AND current;
 SELECT * INTO mine FROM public.trail_itinerary_contributions WHERE version=v.id AND person=actor;
 IF op='withdraw' AND v.id=(p->>'version')::uuid AND mine.revision=(p->>'expected')::int THEN
  UPDATE public.trail_itinerary_contributions SET facts=NULL,calendar=NULL,approved=NULL,revision=revision+1 WHERE version=v.id AND person=actor;
  UPDATE public.trail_itinerary_versions SET generation=generation+1 WHERE id=v.id;
  INSERT INTO public.trail_itinerary_decisions(version,person,revision,generation,action,quote,currency)
   VALUES(v.id,actor,mine.revision+1,v.generation+1,op,q.id,r.binding->>'currency');
  RETURN jsonb_build_object('withdrawn',true,'revision',mine.revision+1);
 END IF;
 IF public.trail_request_current(r,t) IS NOT TRUE THEN RETURN conflict; END IF;
 IF q.id IS NOT NULL AND EXISTS(SELECT FROM jsonb_array_elements(q.legs) leg WHERE (leg->>'until')::bigint<=t) THEN RETURN conflict; END IF;
 IF op='allocate' THEN
  IF actor<>r.viewer OR NOT EXISTS(SELECT FROM public.event_menu_contexts WHERE id=r.context_id AND device_session=device) THEN RETURN '{"error":"forbidden"}'; END IF;
  IF q.id IS NULL OR q.id<>(p->>'quote')::uuid THEN RETURN conflict; END IF;
  IF v.id=(p->>'id')::uuid AND v.allocations=p->'allocations' AND v.previous IS NOT DISTINCT FROM (p->>'replaces')::uuid
   THEN RETURN jsonb_build_object('version',v.id); END IF;
  IF v.id IS DISTINCT FROM (p->>'replaces')::uuid OR EXISTS(SELECT FROM public.trail_itinerary_versions WHERE id=(p->>'id')::uuid) THEN RETURN conflict; END IF;
  -- Saving unchanged material retains its original version, consent and expiry.
  IF v.id IS NOT NULL AND v.allocations=p->'allocations' THEN RETURN jsonb_build_object('version',v.id); END IF;
  SELECT jsonb_agg(s->'price' ORDER BY ord) INTO costs FROM jsonb_array_elements(r.binding->'stops') WITH ORDINALITY e(s,ord);
  SELECT costs||jsonb_agg(s->'fare' ORDER BY ord) INTO costs FROM jsonb_array_elements(q.legs) WITH ORDINALITY e(s,ord);
  IF jsonb_array_length(costs)<>jsonb_array_length(p->'allocations') THEN RETURN conflict; END IF;
  FOR split IN SELECT value FROM jsonb_array_elements(p->'allocations') LOOP
   IF EXISTS(SELECT FROM jsonb_object_keys(split) k WHERE NOT k::uuid=ANY(r.payers)) OR
     (SELECT coalesce(sum(value::numeric),0) FROM jsonb_each_text(split))<>(costs->>idx)::numeric THEN RETURN conflict; END IF;
   idx:=idx+1;
  END LOOP;
  IF EXISTS(SELECT FROM jsonb_array_elements(p->'allocations') x CROSS JOIN LATERAL jsonb_each_text(x) share
   GROUP BY share.key HAVING sum(share.value::numeric)>9007199254740991) THEN RETURN conflict; END IF;
  UPDATE public.trail_itinerary_versions SET current=false WHERE id=v.id;
  INSERT INTO public.trail_itinerary_versions(id,quote,previous,allocations) VALUES((p->>'id')::uuid,q.id,v.id,p->'allocations');
  INSERT INTO public.trail_itinerary_contributions(version,person) SELECT DISTINCT (p->>'id')::uuid,m FROM unnest(r.attendees||r.payers) m;
  RETURN jsonb_build_object('version',p->'id');
 END IF;
 SELECT coalesce(jsonb_agg(coalesce(s->actor::text,'0') ORDER BY ord),'[]'),
   coalesce(sum((s->>actor::text)::numeric),0) INTO charges,amount FROM jsonb_array_elements(v.allocations) WITH ORDINALITY e(s,ord);
 amount:=amount+coalesce((SELECT sum((f.leg->>'fare')::bigint) FROM public.trail_private_fares(v.id) f WHERE f.person=actor),0);
 is_attendee:=actor=ANY(r.attendees);
 is_payer:=actor=ANY(r.payers);
 attendance_ok:=coalesce(mine.approved=v.generation OR mine.attendance_generation=v.generation,false);
 payment_ok:=coalesce(mine.approved=v.generation OR mine.payment_generation=v.generation,false);
 IF op='read' THEN
  RETURN jsonb_build_object('request',r.id,'scope','whole_trail','layout',r.layout,'version',v.id,'generation',v.generation,
   'trail',r.binding->'trail','origin',r.binding->'origin','ready',r.binding->'ready','deadline',r.binding->'deadline',
   'currency',r.binding->'currency','quote',q.id,'stops',(SELECT jsonb_agg(s-'source_receipt' ORDER BY ord) FROM jsonb_array_elements(r.binding->'stops') WITH ORDINALITY e(s,ord)),
   'legs',(SELECT jsonb_agg(l-'receipt' ORDER BY ord) FROM jsonb_array_elements(q.legs) WITH ORDINALITY e(l,ord)),'attendees',r.attendees,
   'stop_attendees',r.binding->'stop_attendees','leg_passengers',r.binding->'leg_passengers',
   'members',(SELECT jsonb_agg(jsonb_build_object('id',pr.id,'name',pr.display_name) ORDER BY pr.id)
     FROM public.profiles pr WHERE pr.id=ANY(r.attendees||actor)),
   'until',r.binding->'until','attending',is_attendee,'paying',is_payer,'attendance_approved',is_attendee AND attendance_ok,
   'payment_approved',is_payer AND payment_ok,'facts_shared',mine.facts IS NOT NULL,'my_facts',mine.facts,
   'session_budget',CASE WHEN actor=r.viewer THEN r.binding->'budget_minor' END,
   'session_requirements',CASE WHEN actor=r.viewer THEN r.binding->'requirements' END,
   'can_approve',v.id IS NOT NULL AND NOT EXISTS(SELECT FROM public.trail_itinerary_contributions x
     WHERE x.version=v.id AND (x.facts IS NULL OR x.calendar IS DISTINCT FROM public.trail_person_calendar(r,x.person,x.facts))),
   'attendance_decision',(SELECT action FROM public.trail_itinerary_decisions WHERE version=v.id AND person=actor
      AND generation=v.generation AND action IN ('approve','approve_attendance','decline_attendance','withdraw_attendance') ORDER BY revision DESC LIMIT 1),
   'payment_decision',(SELECT action FROM public.trail_itinerary_decisions WHERE version=v.id AND person=actor
      AND generation=v.generation AND action IN ('approve','approve_payment','decline_payment','withdraw_payment') ORDER BY revision DESC LIMIT 1),
   'can_allocate',actor=r.viewer AND EXISTS(SELECT FROM public.event_menu_contexts c WHERE c.id=r.context_id AND c.device_session=device),
   'allocation_editor',CASE WHEN actor=r.viewer AND EXISTS(SELECT FROM public.event_menu_contexts c WHERE c.id=r.context_id AND c.device_session=device)
    THEN jsonb_build_object('allocations',v.allocations,'payers',(SELECT jsonb_agg(jsonb_build_object('id',pr.id,'name',pr.display_name,
      'approved',coalesce(x.approved=v.generation OR x.payment_generation=v.generation,false)) ORDER BY pr.id)
      FROM unnest(r.payers) payer JOIN public.profiles pr ON pr.id=payer LEFT JOIN public.trail_itinerary_contributions x ON x.version=v.id AND x.person=payer)) END,
   'previous_my_shares',(SELECT jsonb_agg(coalesce(line->actor::text,'0') ORDER BY ord)
      FROM public.trail_itinerary_versions previous_version
      CROSS JOIN LATERAL jsonb_array_elements(previous_version.allocations) WITH ORDINALITY a(line,ord)
      WHERE previous_version.id=v.previous AND previous_version.quote=q.id AND is_payer),
   'my_shares',charges,'my_amount',amount,'revision',mine.revision,'approved',coalesce(mine.approved=v.generation,false));
 END IF;
 IF v.id IS NULL OR v.id<>(p->>'version')::uuid OR mine.revision<>(p->>'expected')::int THEN RETURN conflict; END IF;
 IF op='share' THEN
  IF actor=r.viewer AND ((p#>>'{facts,ready_at}')::bigint<>(r.binding->>'ready')::bigint OR
     (p#>>'{facts,deadline}')::bigint<>(r.binding->>'deadline')::bigint OR
     (p#>>'{facts,budget_minor}')::bigint-(p#>>'{facts,reserve_minor}')::bigint<>(r.binding->>'budget_minor')::bigint OR
     NOT ((p#>'{facts,requirements}') @> (r.binding->'requirements') AND (r.binding->'requirements') @> (p#>'{facts,requirements}'))) THEN RETURN conflict; END IF;
  IF jsonb_array_length(p#>'{facts,stop_coverage}')<>jsonb_array_length(r.binding->'stops') THEN RETURN conflict; END IF;
  UPDATE public.trail_itinerary_contributions SET facts=p->'facts',calendar=public.trail_person_calendar(r,actor,p->'facts'),
   approved=NULL,revision=revision+1 WHERE version=v.id AND person=actor;
  UPDATE public.trail_itinerary_versions SET generation=generation+1 WHERE id=v.id;
 ELSIF op IN ('approve','approve_attendance','approve_payment','decline_attendance','decline_payment','withdraw_attendance','withdraw_payment') THEN
  IF v.generation IS DISTINCT FROM (p->>'generation')::int OR q.id IS DISTINCT FROM (p->>'quote')::uuid THEN RETURN conflict; END IF;
  IF op='approve' AND r.binding ? 'stop_attendees' THEN RETURN conflict; END IF;
  IF (op IN ('approve_attendance','decline_attendance','withdraw_attendance') AND NOT is_attendee)
   OR (op IN ('approve_payment','decline_payment','withdraw_payment') AND NOT is_payer) THEN RETURN '{"error":"forbidden"}'; END IF;
  IF op IN ('approve','approve_payment') AND (r.binding->>'currency' IS DISTINCT FROM p->>'currency'
    OR amount IS DISTINCT FROM (p->>'amount')::numeric) THEN RETURN conflict; END IF;
  IF op IN ('approve','approve_attendance','approve_payment') AND EXISTS(
    SELECT FROM public.trail_itinerary_contributions x WHERE x.version=v.id AND
    (x.facts IS NULL OR x.calendar IS DISTINCT FROM public.trail_person_calendar(r,x.person,x.facts))) THEN RETURN conflict; END IF;
  IF op IN ('approve','approve_attendance') THEN attendance_ok:=true;
  ELSIF op IN ('decline_attendance','withdraw_attendance') THEN attendance_ok:=false; END IF;
  IF op IN ('approve','approve_payment') THEN payment_ok:=true;
  ELSIF op IN ('decline_payment','withdraw_payment') THEN payment_ok:=false; END IF;
  UPDATE public.trail_itinerary_contributions SET
   attendance_generation=CASE WHEN is_attendee AND attendance_ok THEN v.generation END,
   payment_generation=CASE WHEN is_payer AND payment_ok THEN v.generation END,
   approved=CASE WHEN (NOT is_attendee OR attendance_ok) AND (NOT is_payer OR payment_ok) THEN v.generation END,
   revision=revision+1 WHERE version=v.id AND person=actor;
 ELSE RETURN conflict; END IF;
 INSERT INTO public.trail_itinerary_decisions(version,person,revision,generation,action,quote,currency,amount)
  VALUES(v.id,actor,mine.revision+1,v.generation+CASE WHEN op='share' THEN 1 ELSE 0 END,op,q.id,r.binding->>'currency',
    CASE WHEN op IN ('approve','approve_payment') THEN amount END);
 RETURN jsonb_build_object('revision',mine.revision+1);
END; $$;

ALTER FUNCTION public.trail_fare_context(uuid,uuid,uuid) RENAME TO trail_group_fare_context;
CREATE FUNCTION public.trail_fare_context(actor uuid,target uuid,request_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH base AS MATERIALIZED (SELECT public.trail_group_fare_context(actor,target,request_id) v)
 SELECT CASE WHEN NOT v?'lines' OR lines IS NULL THEN v ELSE v||jsonb_build_object('valid_until',least((v->>'valid_until')::bigint,deadline),
 'lines',(v->'lines')||lines) END FROM base CROSS JOIN LATERAL (
 SELECT min((leg->>'until')::bigint) deadline,jsonb_agg(jsonb_build_object('line',leg->'line','provider',leg->'provider','shares',f.shares,
 'locator',jsonb_build_object('trip',target,'request',request_id,'quote',v->'quote','line',leg->'line','receipt',leg->'receipt'),'terms',f.terms,
 'allocation',jsonb_build_object('trip_id',target,'payer',actor,'amount_minor',leg->'fare','currency',leg->'currency','quote_digest',
 encode(sha256(convert_to(f.terms::text,'UTF8')),'hex'),'revision_digest',
 encode(sha256(convert_to(jsonb_build_array(v->'version',v->'generation',v->'quote',f.terms)::text,'UTF8')),'hex'))) ORDER BY leg->'line') lines
 FROM public.trail_private_fares((v->>'version')::uuid) f WHERE f.person=actor) extra;
$$;
REVOKE ALL ON FUNCTION public.trail_fare_context(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_fare_context(uuid,uuid,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.trail_fare_plan(actor uuid,target uuid,request_id uuid,version_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN extra IS NULL THEN job ELSE job||jsonb_build_object('allocations',(job->'allocations')||extra,'private_until',deadline) END FROM public.trail_itinerary_requests r
 JOIN public.event_menu_contexts c ON c.id=r.context_id AND c.viewer=r.viewer
 CROSS JOIN LATERAL public.ready_whole_trail(r.viewer,c.device_session,(r.binding->>'trail')::uuid,version_id,
   floor(extract(epoch FROM statement_timestamp()))::bigint,true,true) job
 CROSS JOIN LATERAL (SELECT jsonb_agg(f.shares ORDER BY leg->'line') extra,min((leg->>'until')::bigint) deadline
 FROM public.trail_private_fares(version_id) f) private
 WHERE r.trip=target AND r.id=request_id AND actor=ANY(r.payers) AND job->>'request'=r.id::text;
$$;
CREATE OR REPLACE FUNCTION public.trail_claim_funded_fare(actor uuid,target uuid,request_id uuid,p jsonb,plan jsonb,budgets jsonb)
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
 SELECT least((plan->>'private_until')::bigint,(plan#>>'{binding,until}')::bigint,(plan#>>'{binding,deadline}')::bigint,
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
  UNION ALL SELECT (f.leg->>'line')::int,f.leg->>'receipt',f.shares FROM public.trail_private_fares(version_id) f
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
 FOR share IN SELECT DISTINCT key::uuid payer FROM jsonb_array_elements(plan->'allocations') a,LATERAL jsonb_each_text(a) t WHERE t.value::bigint>0
   UNION SELECT f.person FROM public.trail_private_fares(version_id) f LOOP
   paid:=paid AND EXISTS(SELECT FROM public.trail_party_funding f WHERE f.trip=target AND f.version=version_id AND f.generation=gen
     AND f.payer=share.payer AND f.currency=c AND f.closed_at IS NULL AND f.valid_until>extract(epoch FROM statement_timestamp()));
 END LOOP;
 RETURN jsonb_build_object('plan',plan,'booked',all_booked,'funded',coalesce(paid,false),'fares',current_fares);
END; $$;
COMMIT;
