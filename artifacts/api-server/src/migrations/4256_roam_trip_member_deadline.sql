BEGIN;
-- Expose the current party response deadline on the existing scoped Trips review.
CREATE OR REPLACE FUNCTION public.roam_trip_action(actor uuid,link_key uuid,op text,terms jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE l public.roam_trip_links; o public.roam_occurrences; s public.trip_plan_items; selected uuid[];
 token uuid; result jsonb; member jsonb; native jsonb; authorized boolean;
BEGIN
 IF op='propose' THEN
  SELECT array_agg(DISTINCT x::uuid ORDER BY x::uuid) INTO selected FROM jsonb_array_elements_text(terms->'people') x;
  IF NOT coalesce(actor=ANY(selected),false) OR cardinality(selected)<>jsonb_array_length(terms->'people') THEN RETURN '{"error":"invalid_party"}'; END IF;
  l.id:=link_key;l.stop_id:=(terms->>'stop')::uuid;l.stop_version:=(terms->>'version')::bigint;l.outing_id:=(terms->>'outing')::uuid;
  l.checkpoint:=(terms->>'checkpoint')::integer;l.people:=selected;l.booker:=actor;
  IF NOT public.roam_trip_scope(l) OR NOT EXISTS(SELECT FROM public.roam_occurrences WHERE id=l.outing_id AND checkpoint=l.checkpoint AND active AND ends_at>clock_timestamp())
   THEN RETURN '{"error":"not_found"}'; END IF;
  INSERT INTO public.roam_trip_links(id,stop_id,stop_version,outing_id,checkpoint,booker,people)
  VALUES(l.id,l.stop_id,l.stop_version,l.outing_id,l.checkpoint,l.booker,l.people) ON CONFLICT DO NOTHING;
 END IF;
 SELECT * INTO l FROM public.roam_trip_links WHERE id=link_key FOR UPDATE;
 IF NOT FOUND OR NOT actor=ANY(l.people) THEN RETURN '{"error":"not_found"}'; END IF;
 IF op='propose' AND (l.people<>selected OR l.booker<>actor OR l.stop_id<>(terms->>'stop')::uuid OR l.stop_version<>(terms->>'version')::bigint
 OR l.outing_id<>(terms->>'outing')::uuid OR l.checkpoint<>(terms->>'checkpoint')::int) THEN RETURN '{"error":"identity_conflict"}'; END IF;
 SELECT * INTO s FROM public.trip_plan_items WHERE id=l.stop_id FOR SHARE;
 SELECT * INTO o FROM public.roam_occurrences WHERE id=l.outing_id FOR UPDATE;
 IF NOT public.roam_trip_scope(l) THEN RETURN '{"error":"not_found"}'; END IF;
 IF op='consent' THEN
  IF EXISTS(SELECT FROM public.roam_parties p WHERE p.outing_id=o.id AND p.booker_id=l.booker AND p.request_id=l.id AND p.state='checked_in' AND p.checkpoint<>o.checkpoint) THEN RETURN '{"error":"already_checked_in"}'; END IF;
  IF (terms->>'checkpoint')::int IS DISTINCT FROM o.checkpoint OR NOT o.active OR o.ends_at<=clock_timestamp() THEN RETURN '{"error":"review_selection_again"}'; END IF;
  UPDATE public.roam_trip_links SET checkpoint=o.checkpoint,consented=CASE WHEN checkpoint<>o.checkpoint THEN ARRAY[actor] ELSE array_append(array_remove(consented,actor),actor) END WHERE id=l.id RETURNING * INTO l;
 ELSIF op='revoke' THEN
  UPDATE public.roam_trip_links SET consented=array_remove(consented,actor) WHERE id=l.id RETURNING * INTO l;
 ELSIF op='submit' THEN
  IF actor<>l.booker THEN RETURN '{"error":"forbidden"}'; END IF;
  IF l.receipt IS NULL THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(person::text,4059)) FROM unnest(l.people) person ORDER BY person;
   IF EXISTS(SELECT FROM unnest(l.people) person WHERE public.roam_party_conflict(o,person,NULL)) THEN RETURN '{"error":"other_commitment"}';END IF;
   IF NOT l.people<@l.consented OR o.checkpoint<>l.checkpoint THEN RETURN '{"error":"party_review_required"}'; END IF;
   IF EXISTS(SELECT FROM public.roam_parties p WHERE p.outing_id=o.id AND p.booker_id=actor AND
    (p.state IN ('approved','checked_in') OR (p.state IN ('held','reconfirm','pending','waitlisted') AND p.deadline>clock_timestamp()))) THEN RETURN '{"error":"existing_membership"}'; END IF;
   IF o.venue IS NOT NULL THEN
    INSERT INTO public.roam_reviewed_cards(outing_id,viewer,party,checkpoint,venue,city,expires_at,lane)
    SELECT o.id,actor,cardinality(l.people),l.checkpoint,o.venue,v.city,least(o.meet_until,o.request_until),'trip' FROM public.places v WHERE v.id=o.venue RETURNING roam_reviewed_cards.token INTO token;
   END IF;
   result:=public.roam_admission_command(o.id,actor,l.id,jsonb_strip_nulls(jsonb_build_object('action','request','checkpoint',l.checkpoint,'party',cardinality(l.people),'card',token)));
   IF result?'error' THEN RETURN result; END IF;
   UPDATE public.roam_trip_links SET receipt=result WHERE id=l.id RETURNING * INTO l;
  END IF;
 ELSIF op NOT IN ('read','propose') THEN RETURN '{"error":"invalid_action"}'; END IF;
 native:=public.roam_read_admission(o.id,l.booker);member:=native->'mine';
 authorized:=coalesce(member->>'requestId'=l.id::text AND (member->>'party')::int=cardinality(l.people) AND l.people<@l.consented
 AND (member->>'checkpoint')::int=l.checkpoint AND (o.checkpoint=l.checkpoint OR member->>'state'='checked_in') AND o.active AND o.ends_at>clock_timestamp(),false);
 RETURN jsonb_build_object('id',l.id,'stop',s.id,'title',s.title,'outing',o.id,'meeting',o.meeting,'checkpoint',o.checkpoint,
 'coordinatorState',CASE WHEN actor=l.booker THEN (SELECT j.state FROM public.roam_core_jobs j JOIN public.roam_delegations d ON d.link=j.link AND d.review=j.review AND d.principal=j.principal WHERE j.link=l.id) END,'reviewedCheckpoint',l.checkpoint,'meetUntil',o.meet_until,'booker',l.booker,'attendees',l.people,'myConsent',actor=ANY(l.consented),
 'consentCount',cardinality(l.consented),'receipt',l.receipt,'currentState',CASE WHEN member->>'requestId'=l.id::text THEN member->>'state' END,
 'memberDeadline',CASE WHEN member->>'requestId'=l.id::text AND member->>'state' IN ('held','reconfirm','pending','waitlisted') THEN member->'deadline' END,
 'memberCheckpoint',CASE WHEN member->>'requestId'=l.id::text THEN member->'checkpoint' END,
 'wholePartyApproved',coalesce(authorized AND member->>'state' IN ('checked_in','approved'),false));
END $$;

COMMIT;
