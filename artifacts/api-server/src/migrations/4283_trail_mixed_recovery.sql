BEGIN;
CREATE TABLE public.trail_mixed_recoveries(
 id uuid PRIMARY KEY,trip uuid NOT NULL,request uuid NOT NULL,version uuid NOT NULL,generation bigint NOT NULL,stop uuid NOT NULL,
 organizer uuid NOT NULL,principal uuid NOT NULL,rab uuid NOT NULL CONSTRAINT trail_mixed_recoveries_rab_key UNIQUE,roam uuid NOT NULL CONSTRAINT trail_mixed_recoveries_roam_key UNIQUE,
 previous uuid CONSTRAINT trail_mixed_recoveries_previous_key UNIQUE REFERENCES public.trail_mixed_recoveries(id),status text NOT NULL DEFAULT 'pending',
 original_release_observed_at timestamptz,due timestamptz NOT NULL DEFAULT clock_timestamp(),lease uuid,CONSTRAINT trail_mixed_recoveries_version_generation_stop_key UNIQUE(version,generation,stop)
);
ALTER TABLE public.trail_mixed_recoveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_mixed_recoveries FROM PUBLIC,anon,authenticated,service_role;

-- Read original operation identities. Disappearance, stale seats and a submitted
-- host request without admitted seats cannot establish completion or release.
CREATE FUNCTION public.trail_mixed_native(x public.trail_mixed_recoveries) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v jsonb;
BEGIN
 SELECT jsonb_build_object('booking',b.id,'link',l.id,'rabReview',a.review,'roamReview',j.review,
 'rabReceipt',a.receipt,'roamReceipt',z.receipt,'rabState',a.state,'roamState',z.state,
 'assigned',a.state='confirmed' AND jsonb_typeof(a.receipt)='object' AND b.status IN ('scheduled','confirmed','in_progress')
 AND b.buddy_id=a.buddy AND b.rab_generation=a.generation AND b.rab_quote_version=a.quote,
 'admitted',z.state='submitted' AND z.receipt->>'actionKey' IS NOT NULL AND l.people<@l.consented
 AND o.active AND ((p.state='approved' AND l.checkpoint=o.checkpoint AND p.checkpoint=o.checkpoint) OR p.state='checked_in')
 AND p.party=cardinality(l.people),
 'rabReleased',(a.state='no_effect' AND b.status NOT IN ('scheduled','confirmed','in_progress','completed') AND
 NOT EXISTS(SELECT FROM public.rab_owner_operations other WHERE other.booking_id=b.id AND other.id<>a.id AND other.state IN ('held','executing','confirmed'))
 AND (b.payment_status IN ('unpaid','canceled','cancelled','voided','failed') OR EXISTS(SELECT FROM public.rent_buddy_booking_payments pmt
 WHERE pmt.booking_id=b.id AND pmt.state IN ('canceled','failed')))
 AND NOT EXISTS(SELECT FROM public.rent_buddy_booking_payments payment WHERE payment.booking_id=b.id
 AND (payment.state NOT IN ('canceled','failed') OR payment.amount_captured_minor>payment.amount_refunded_minor))) OR b.status IN ('cancelled','cancelled_by_buddy','cancelled_by_traveler'),
 'roamReleased',(p.state='withdrawn' OR (z.state='fenced' AND p.request_id IS NULL)) AND NOT EXISTS(
 SELECT FROM public.roam_parties other LEFT JOIN public.roam_trip_links linked ON linked.id=other.request_id AND linked.outing_id=other.outing_id
 WHERE other.outing_id=o.id AND other.request_id<>l.id AND other.state IN ('pending','approved','checked_in','held','reconfirm','waitlisted')
 AND (other.booker_id=ANY(l.people) OR linked.people&&l.people)),
 'currentTerms',a.quote=b.rab_quote_version AND a.generation=b.rab_generation AND a.buddy=b.buddy_id AND NOT b.rab_quote_retired
 AND b.rab_meeting_label=o.meeting AND a.amount_minor=b.reviewed_total_minor AND a.payer=b.traveler_id AND public.roam_trip_scope(l),
 'place',o.venue,'starts',extract(epoch FROM o.starts_at),'ends',extract(epoch FROM o.ends_at),
 'rabStarts',extract(epoch FROM b.rab_starts_at),'rabEnds',extract(epoch FROM b.rab_starts_at+b.duration_h*interval '1 hour'),
 'people',to_jsonb(l.people),'party',b.group_size,'payer',a.payer,'rabPrice',a.amount_minor,
 'currency','USD','originalPayment',b.payment_status)
 INTO v FROM public.rab_owner_operations a JOIN public.rent_buddy_bookings b ON b.id=a.booking_id
 JOIN public.roam_core_jobs j ON j.operation=x.roam AND j.principal=x.principal
 JOIN public.roam_trip_links l ON l.id=j.link JOIN public.roam_occurrences o ON o.id=l.outing_id
 JOIN public.trip_plan_items i ON i.id=l.stop_id AND i.trip_id=x.trip
 LEFT JOIN public.roam_coord_operations z ON z.operation=j.operation AND z.link=l.id AND z.principal=j.principal AND z.review=j.review
 LEFT JOIN public.roam_parties p ON p.outing_id=o.id AND p.booker_id=l.booker AND p.request_id=l.id
 WHERE a.id=x.rab AND a.issuer=x.principal AND b.trip_id=x.trip AND b.traveler_id=x.organizer AND l.booker=x.organizer;
 RETURN v;
END; $$;

CREATE FUNCTION public.trail_mixed_matches(x public.trail_mixed_recoveries,plan jsonb,n jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT coalesce((SELECT n->'currentTerms'='true' AND s->>'place'=n->>'place' AND (s->>'start')::numeric=(n->>'starts')::numeric
 AND (s->>'start')::numeric=(n->>'rabStarts')::numeric AND (s->>'start')::numeric+(s->>'duration')::numeric=(n->>'ends')::numeric
 AND (n->>'ends')::numeric=(n->>'rabEnds')::numeric AND (s->>'price')::bigint=(n->>'rabPrice')::bigint
 AND plan#>>'{binding,currency}'=n->>'currency' AND jsonb_array_length(n->'people')=(n->>'party')::int
 AND n->'people' @> attendees AND n->'people' <@ attendees
 FROM jsonb_array_elements(plan#>'{binding,stops}') WITH ORDINALITY t(s,ord)
 CROSS JOIN LATERAL (SELECT coalesce(plan#>'{binding,stop_attendees}'->(ord::int-1),plan->'attendees') attendees) g
 WHERE s->>'stop'=x.stop::text),false);
$$;

-- Canceled occupancy and refunded cash are independent facts. Keep every
-- original booking once, including an uncertain authorization or surviving charge.
CREATE OR REPLACE FUNCTION public.trail_service_evidence(actor uuid,target uuid,version_id uuid,generation_id bigint,c text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE totals jsonb;
BEGIN
 IF c<>'USD' OR NOT EXISTS(SELECT FROM public.trail_mixed_recoveries WHERE trip=target) THEN RETURN '{"known":"0","selected":"0"}';END IF;
 WITH commitments AS (
 SELECT b.id,a.amount_minor AS price,
 greatest(CASE WHEN a.state IN ('held','executing','confirmed') AND b.status NOT IN ('cancelled','cancelled_by_traveler','cancelled_by_buddy','declined','expired')
   THEN a.amount_minor ELSE 0 END,
 coalesce((SELECT sum(CASE WHEN p.state IN ('creating','awaiting_payment','processing','disputed') THEN p.amount_minor
 ELSE greatest(0,p.amount_captured_minor-p.amount_refunded_minor) END) FROM public.rent_buddy_booking_payments p
 WHERE p.booking_id=b.id AND p.currency=c),CASE WHEN b.payment_status IN ('paid','succeeded','partially_refunded','authorized','pending')
 THEN a.amount_minor ELSE 0 END)) AS owed,
 CASE WHEN m.version=version_id AND m.generation=generation_id AND v.current AND public.trail_mixed_matches(m,jsonb_build_object('binding',r.binding,'attendees',r.attendees),public.trail_mixed_native(m))
 THEN coalesce((v.allocations->(stop.ord::int-1)->>actor::text)::bigint,0) ELSE 0 END AS selected
 FROM public.trail_mixed_recoveries m JOIN public.rab_owner_operations a ON a.id=m.rab AND a.payer=actor
 JOIN public.rent_buddy_bookings b ON b.id=a.booking_id AND b.trip_id=m.trip
 JOIN public.trail_itinerary_requests r ON r.id=m.request
 LEFT JOIN public.trail_itinerary_versions v ON v.id=m.version
 LEFT JOIN LATERAL jsonb_array_elements(r.binding->'stops') WITH ORDINALITY stop(s,ord) ON stop.s->>'stop'=m.stop::text
 WHERE m.trip=target), by_booking AS (
 SELECT id,max(owed) owed,max(least(owed,price,selected)) selected FROM commitments GROUP BY id)
 SELECT jsonb_build_object('known',coalesce(sum(owed),0)::text,'selected',coalesce(sum(selected),0)::text) INTO totals FROM by_booking;
 RETURN totals;
END;$$;

CREATE FUNCTION public.trail_reviewed_job(actor uuid,target uuid,request_id uuid,version_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT job FROM public.trail_itinerary_requests r JOIN public.event_menu_contexts c ON c.id=r.context_id AND c.viewer=r.viewer
 CROSS JOIN LATERAL public.ready_whole_trail(r.viewer,c.device_session,(r.binding->>'trail')::uuid,version_id,
 floor(extract(epoch FROM statement_timestamp()))::bigint,true,true) job
 WHERE r.trip=target AND r.id=request_id AND actor=ANY(r.attendees||r.payers) AND job->>'request'=r.id::text;
$$;
CREATE FUNCTION public.trail_mixed_register(actor uuid,target uuid,request_id uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE x public.trail_mixed_recoveries; old public.trail_mixed_recoveries; plan jsonb; n jsonb;
BEGIN
 x.id:=(p->>'id')::uuid;x.trip:=target;x.request:=request_id;x.organizer:=actor;x.version:=(p->>'version')::uuid;
 x.stop:=(p->>'stop')::uuid;x.rab:=(p->>'rab')::uuid;x.roam:=(p->>'roam')::uuid;x.previous:=(p->>'previous')::uuid;
 SELECT principal INTO x.principal FROM public.roam_core_jobs WHERE operation=x.roam
 AND (lease IS NULL OR state<>'queued' OR EXISTS(SELECT FROM public.trail_mixed_recoveries existing WHERE existing.roam=x.roam)) FOR UPDATE;
 IF x.principal IS NULL THEN RETURN '{"error":"conflict"}';END IF;
 plan:=public.trail_reviewed_job(actor,target,request_id,x.version);
 x.generation:=(p->>'generation')::bigint;
 IF plan IS NULL OR plan->'generation' IS DISTINCT FROM p->'generation' OR NOT EXISTS(SELECT FROM public.trail_itinerary_requests r
 WHERE r.id=x.request AND r.viewer=actor) THEN RETURN '{"error":"forbidden"}'; END IF;
 n:=public.trail_mixed_native(x);
 IF n->>'rabReview' IS DISTINCT FROM p->>'rabReview' OR n->>'roamReview' IS DISTINCT FROM p->>'roamReview' OR NOT public.trail_mixed_matches(x,plan,n) THEN RETURN '{"error":"conflict"}'; END IF;
 IF EXISTS(SELECT FROM public.trail_mixed_recoveries prior WHERE prior.request=x.request AND prior.stop=x.stop AND prior.version<>x.version
 AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries replacement WHERE replacement.previous=prior.id) AND prior.id IS DISTINCT FROM x.previous)
 THEN RETURN '{"error":"conflict"}';END IF;
 IF x.previous IS NULL AND EXISTS(SELECT FROM public.trail_itinerary_requests r JOIN public.trail_mixed_recoveries prior ON prior.request=r.previous
   WHERE r.id=x.request AND (prior.stop=x.stop OR NOT EXISTS(SELECT FROM public.trail_mixed_recoveries replacement WHERE replacement.previous=prior.id)))
 THEN RETURN '{"error":"conflict"}';END IF;
 IF x.previous IS NOT NULL THEN
  SELECT * INTO old FROM public.trail_mixed_recoveries WHERE id=x.previous AND trip=target AND organizer=actor FOR UPDATE;
  IF NOT FOUND OR x.rab=old.rab OR x.roam=old.roam OR NOT EXISTS(SELECT FROM public.trail_itinerary_requests r
    WHERE r.id=x.request AND (r.previous=old.request OR (r.id=old.request AND old.stop=x.stop AND old.version<>x.version))) THEN RETURN '{"error":"conflict"}'; END IF;
 END IF;
 INSERT INTO public.trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam,previous)
 VALUES(x.id,x.trip,x.request,x.version,x.generation,x.stop,actor,x.principal,x.rab,x.roam,x.previous) ON CONFLICT DO NOTHING;
 IF NOT EXISTS(SELECT FROM public.trail_mixed_recoveries s WHERE s.id=x.id AND (s.trip,s.request,s.version,s.generation,s.stop,s.rab,s.roam,s.organizer,s.previous)
 IS NOT DISTINCT FROM (target,request_id,x.version,x.generation,x.stop,x.rab,x.roam,actor,x.previous)) THEN RETURN '{"error":"conflict"}';END IF;
 RETURN jsonb_build_object('id',x.id,'registered',true);
END; $$;

-- The normal Trips dispatch endpoint can enroll both operations before the
-- ordinary worker sees the queued Roam job. Roll back delegation on refusal.
CREATE FUNCTION public.trail_enqueue_mixed(actor uuid,link_key uuid,terms jsonb,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE job jsonb; result jsonb;
BEGIN
 job:=public.roam_core_enqueue(actor,link_key,terms);
 IF job?'error' THEN RETURN job;END IF;
 result:=public.trail_mixed_register(actor,(p->>'trip')::uuid,(p->>'request')::uuid,
   p||jsonb_build_object('roam',job->'operation','roamReview',(SELECT review FROM public.roam_core_jobs WHERE operation=(job->>'operation')::uuid AND link=link_key)));
 IF NOT coalesce((result->>'registered')::boolean,false) THEN RAISE EXCEPTION USING ERRCODE='P4106'; END IF;
 RETURN result||jsonb_build_object('operation',job->'operation');
EXCEPTION WHEN SQLSTATE 'P4106' THEN RETURN '{"error":"review_selection_again"}';
END; $$;
REVOKE ALL ON FUNCTION public.trail_enqueue_mixed(uuid,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_enqueue_mixed(uuid,uuid,jsonb,jsonb) TO service_role;

-- Bind refreshed attendance and payment grants to the point at which both
-- original owners were first observed released. Pre-cancellation grants cannot dispatch.
CREATE FUNCTION public.trail_replacement_approved(x public.trail_mixed_recoveries) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT x.previous IS NULL OR (x.original_release_observed_at IS NOT NULL AND NOT EXISTS(
 SELECT FROM public.trail_itinerary_requests r CROSS JOIN LATERAL (
 SELECT person,'approve_attendance' AS action FROM unnest(r.attendees) person UNION ALL
 SELECT person,'approve_payment' FROM unnest(r.payers) person) grants
 WHERE r.id=x.request AND NOT EXISTS(SELECT FROM public.trail_itinerary_decisions d WHERE d.version=x.version AND d.generation=x.generation
 AND d.person=grants.person AND d.action=grants.action AND d.decided_at>=x.original_release_observed_at)));
$$;
REVOKE ALL ON FUNCTION public.trail_replacement_approved(public.trail_mixed_recoveries) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.trail_review_detail(actor uuid,device uuid,target uuid,request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE mine jsonb; released timestamptz;
BEGIN
 mine:=public.trail_review_action(actor,device,target,request_id,'read','{}');
 IF mine?'error' OR mine->>'version' IS NULL THEN RETURN mine;END IF;
 SELECT max(m.original_release_observed_at) INTO released FROM public.trail_mixed_recoveries m
 WHERE m.request=request_id AND m.trip=target AND m.version=(mine->>'version')::uuid AND m.generation=(mine->>'generation')::bigint;
 IF released IS NULL THEN RETURN mine;END IF;
 RETURN mine||jsonb_build_object('reapprove_attendance',mine->'attending'='true' AND NOT EXISTS(
 SELECT FROM public.trail_itinerary_decisions d WHERE d.version=(mine->>'version')::uuid AND d.person=actor AND d.generation=(mine->>'generation')::bigint
 AND d.action='approve_attendance' AND d.decided_at>=released),
 'reapprove_payment',mine->'paying'='true' AND NOT EXISTS(
 SELECT FROM public.trail_itinerary_decisions d WHERE d.version=(mine->>'version')::uuid AND d.person=actor AND d.generation=(mine->>'generation')::bigint
 AND d.action='approve_payment' AND d.decided_at>=released));
END; $$;
REVOKE ALL ON FUNCTION public.trail_review_detail(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_review_detail(uuid,uuid,uuid,uuid) TO service_role;
CREATE FUNCTION public.trail_mixed_claim(worker uuid,claim uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE x public.trail_mixed_recoveries; n jsonb; prior jsonb; plan jsonb;
BEGIN
 SELECT * INTO x FROM public.trail_mixed_recoveries WHERE principal=worker AND status<>'completed' AND due<=clock_timestamp()
 ORDER BY due,id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN '{}'; END IF;
 UPDATE public.trail_mixed_recoveries SET due=clock_timestamp()+interval '30 seconds',lease=claim WHERE id=x.id;
 IF x.previous IS NOT NULL THEN
  SELECT public.trail_mixed_native(s) INTO prior FROM public.trail_mixed_recoveries s WHERE s.id=x.previous;
  IF NOT coalesce((prior->>'rabReleased')::boolean AND (prior->>'roamReleased')::boolean,false) THEN
   UPDATE public.trail_mixed_recoveries SET status='awaiting_original_release' WHERE id=x.id;RETURN '{"waiting":true}';END IF;
  IF x.original_release_observed_at IS NULL THEN
   UPDATE public.trail_mixed_recoveries SET original_release_observed_at=clock_timestamp() WHERE id=x.id RETURNING * INTO x;
  END IF;
  IF NOT public.trail_replacement_approved(x) THEN
   UPDATE public.trail_mixed_recoveries SET status='awaiting_reapproval' WHERE id=x.id;RETURN '{"waiting":true}';END IF;
 END IF;
 n:=public.trail_mixed_native(x);
 plan:=public.trail_reviewed_job(x.organizer,x.trip,x.request,x.version);
 IF plan IS NULL OR plan->'generation' IS DISTINCT FROM to_jsonb(x.generation) OR NOT public.trail_mixed_matches(x,plan,n) THEN
 UPDATE public.trail_mixed_recoveries SET status='review_required' WHERE id=x.id;RETURN '{"waiting":true}';END IF;
 IF n->'assigned'='true' AND n->'admitted'='true' THEN
 UPDATE public.roam_core_jobs SET state='submitted',receipt=n->'roamReceipt',lease=NULL WHERE operation=x.roam AND state='queued';
 UPDATE public.trail_mixed_recoveries SET status='completed' WHERE id=x.id;RETURN '{"completed":true}';END IF;
 UPDATE public.trail_mixed_recoveries SET status=CASE WHEN n->'assigned'='true' OR n->'admitted'='true' THEN 'partial' ELSE 'pending' END WHERE id=x.id;
 RETURN jsonb_build_object('id',x.id,'trip',x.trip,'version',x.version,'rab',x.rab,'roam',x.roam,'native',n,'plan',plan);
END; $$;
CREATE FUNCTION public.trail_mixed_status(actor uuid,target uuid,request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE x public.trail_mixed_recoveries; n jsonb; entries jsonb:='[]';
BEGIN
 IF NOT EXISTS(SELECT FROM public.trail_itinerary_requests r WHERE r.id=request_id AND r.trip=target AND r.viewer=actor)
 OR NOT EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=target AND m.user_id=actor AND m.status='accepted'
 AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only') THEN RETURN '{"error":"forbidden"}'; END IF;
 FOR x IN SELECT * FROM public.trail_mixed_recoveries m WHERE m.request=request_id AND m.trip=target AND m.organizer=actor ORDER BY m.stop LOOP
  n:=public.trail_mixed_native(x);
  entries:=entries||jsonb_build_array(jsonb_build_object('id',x.id,'stop',x.stop,'previous',x.previous,
   'state',CASE WHEN x.previous IS NOT NULL AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries old CROSS JOIN LATERAL public.trail_mixed_native(old) original WHERE old.id=x.previous AND original->'rabReleased'='true' AND original->'roamReleased'='true') THEN 'awaiting_original_release' WHEN NOT public.trail_replacement_approved(x) THEN 'awaiting_reapproval' WHEN NOT public.trail_mixed_matches(x,public.trail_reviewed_job(actor,target,request_id,x.version),n) THEN 'review_required' WHEN n->'assigned'='true' AND n->'admitted'='true' THEN 'completed' WHEN n->'assigned'='true' OR n->'admitted'='true' THEN 'partial'
    WHEN x.status='completed' THEN 'review_required' ELSE x.status END,'rab_confirmed',coalesce(n->'assigned','false'),
    'roam_admitted',coalesce(n->'admitted','false')));
 END LOOP;
 RETURN jsonb_build_object('items',entries);
END;$$;
REVOKE ALL ON FUNCTION public.trail_mixed_status(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_mixed_status(uuid,uuid,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.roam_core_claim(worker_principal uuid,claim uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE j record;
BEGIN
 SELECT c.* INTO j FROM public.roam_core_jobs c WHERE NOT EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=c.operation) AND  principal=worker_principal AND state='queued' AND due<=clock_timestamp()
 ORDER BY due,operation LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND OR EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=j.operation) THEN RETURN '{}'; END IF;
 UPDATE public.roam_core_jobs SET lease=claim,due=clock_timestamp()+interval '30 seconds' WHERE operation=j.operation;
 RETURN jsonb_build_object('operation',j.operation,'review',j.review,'link',j.link);
END $$;
REVOKE ALL ON FUNCTION public.roam_core_claim(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_core_claim(uuid,uuid) TO service_role;
CREATE FUNCTION public.trail_mixed_permit(worker uuid,key uuid,claim uuid,plan jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE x public.trail_mixed_recoveries; prior jsonb;
BEGIN
 SELECT * INTO x FROM public.trail_mixed_recoveries WHERE id=key AND principal=worker AND lease=claim AND due>clock_timestamp() FOR UPDATE;
 IF NOT FOUND OR public.trail_reviewed_job(x.organizer,x.trip,x.request,x.version) IS DISTINCT FROM plan OR plan IS NULL
 OR NOT public.trail_replacement_approved(x) OR NOT public.trail_mixed_matches(x,plan,public.trail_mixed_native(x)) THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(x.trip::text,4104));
 IF EXISTS(SELECT FROM jsonb_array_elements(plan->'allocations') a,LATERAL jsonb_each_text(a) s
   WHERE s.value::bigint>0 AND NOT EXISTS(SELECT FROM public.trail_party_funding f WHERE f.trip=x.trip AND f.version=x.version
   AND f.generation=x.generation AND f.payer=s.key::uuid AND f.currency=plan#>>'{binding,currency}' AND f.closed_at IS NULL)) THEN RETURN false; END IF;
 IF x.previous IS NULL THEN RETURN true;END IF;
 SELECT public.trail_mixed_native(s) INTO prior FROM public.trail_mixed_recoveries s WHERE s.id=x.previous;
 RETURN coalesce((prior->>'rabReleased')::boolean AND (prior->>'roamReleased')::boolean,false);
END; $$;
REVOKE ALL ON FUNCTION public.trail_mixed_permit(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_mixed_permit(uuid,uuid,uuid,jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.trail_mixed_native(public.trail_mixed_recoveries),public.trail_mixed_matches(public.trail_mixed_recoveries,jsonb,jsonb),
 public.trail_reviewed_job(uuid,uuid,uuid,uuid),public.trail_mixed_register(uuid,uuid,uuid,jsonb),public.trail_mixed_claim(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_reviewed_job(uuid,uuid,uuid,uuid),public.trail_mixed_register(uuid,uuid,uuid,jsonb),public.trail_mixed_claim(uuid,uuid) TO service_role;
COMMIT;
