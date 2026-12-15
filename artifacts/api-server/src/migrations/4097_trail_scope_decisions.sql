BEGIN;
-- A receipt under 4092 approved the complete review. Until edited it still covers its original generation.
ALTER TABLE public.trail_itinerary_contributions
 ADD COLUMN attendance_generation integer, ADD COLUMN payment_generation integer;
ALTER TABLE public.trail_itinerary_decisions DROP CONSTRAINT trail_itinerary_decisions_action_check,
 ADD CHECK(action IN ('share','approve','withdraw','approve_attendance','approve_payment',
   'decline_attendance','decline_payment','withdraw_attendance','withdraw_payment'));
CREATE OR REPLACE FUNCTION public.trail_review_action(actor uuid,device uuid,target uuid,request_id uuid,op text,p jsonb)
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
CREATE OR REPLACE FUNCTION public.list_trail_reviews(actor uuid,target uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('requests',coalesce(jsonb_agg(jsonb_build_object('request',r.id,'context',r.context_id,'trail',r.binding->'trail',
   'layout',r.layout,'title',CASE WHEN public.trail_request_current(r,floor(extract(epoch FROM statement_timestamp()))::bigint)
      THEN (SELECT tr.title FROM public.trails tr WHERE tr.id=(r.binding->>'trail')::uuid) END,'current',public.trail_request_current(r,floor(extract(epoch FROM statement_timestamp()))::bigint)) ORDER BY r.id),'[]'))
 FROM public.trail_itinerary_requests r WHERE r.trip=target AND r.active AND actor=ANY(r.attendees||r.payers)
 AND EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=target AND m.user_id=actor AND m.status='accepted' AND m.role IN ('owner','member')
 AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only')
 AND (r.viewer=actor OR public.trail_request_current(r,floor(extract(epoch FROM statement_timestamp()))::bigint));
$$;
COMMIT;
