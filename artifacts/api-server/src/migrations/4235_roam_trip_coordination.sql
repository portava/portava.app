BEGIN;
-- Trips owns the existing stop; Roam owns its one request and all seats.
CREATE TABLE public.roam_trip_links (
 id uuid PRIMARY KEY, stop_id uuid NOT NULL REFERENCES public.trip_plan_items ON DELETE CASCADE,
 stop_version bigint NOT NULL, outing_id uuid NOT NULL REFERENCES public.roam_occurrences ON DELETE CASCADE,
 checkpoint integer NOT NULL, booker uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
 people uuid[] NOT NULL CHECK(cardinality(people)>0 AND booker=ANY(people)), consented uuid[] NOT NULL DEFAULT '{}',
 receipt jsonb, UNIQUE(stop_id,stop_version,outing_id,booker,checkpoint)
);
ALTER TABLE public.roam_trip_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_trip_links FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.roam_trip_scope(link public.roam_trip_links) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT EXISTS (SELECT FROM public.trip_plan_items s JOIN public.trips t ON t.id=s.trip_id
 JOIN public.roam_occurrences o ON o.id=link.outing_id
 WHERE EXISTS(SELECT FROM public.feature_flags WHERE flag='roam_public_live_plans_enabled' AND enabled) AND s.id=link.stop_id AND s.version=link.stop_version AND s.removed_at IS NULL AND s.status IN ('tentative','confirmed','in_progress') AND t.status::text NOT IN ('archived','cancelled','completed')
 AND s.privacy_scope='crew' AND s.plan_scope='all_crew' AND s.subgroup_id IS NULL
 AND s.visibility='members' AND NOT coalesce(s.location_is_private,true)
 AND (t.owner_id=link.booker OR s.creator_id=link.booker)
 AND s.starts_at<=o.starts_at AND o.ends_at<=s.ends_at AND s.place_id=coalesce(o.venue,
 (SELECT place_id FROM public.shared_moments WHERE id=o.moment_id))
 AND NOT EXISTS (SELECT FROM unnest(link.people) person WHERE
 (person<>t.owner_id AND NOT EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=t.id AND m.user_id=person AND m.status='accepted'))
 OR NOT public.roam_can_view(o,person) OR person=o.host_id OR person=ANY(o.cohosts)
 OR EXISTS(SELECT FROM unnest(link.people) peer WHERE authz.is_blocked(person,peer))))
$$;

CREATE FUNCTION public.roam_party_conflict(event public.roam_occurrences,person uuid,except_request uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.roam_parties p JOIN public.roam_occurrences other ON other.id=p.outing_id
 LEFT JOIN public.roam_trip_links link ON link.id=p.request_id AND link.outing_id=p.outing_id AND link.booker=p.booker_id
 WHERE (p.booker_id=person OR person=ANY(link.people)) AND p.request_id IS DISTINCT FROM except_request
 AND other.active AND clock_timestamp()<other.ends_at AND other.starts_at<event.ends_at AND event.starts_at<other.ends_at
 AND (p.state IN ('approved','checked_in') OR (p.state IN ('pending','waitlisted','held','reconfirm') AND p.deadline>clock_timestamp())))
$$;
REVOKE ALL ON FUNCTION public.roam_party_conflict(public.roam_occurrences,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.roam_trip_action(actor uuid,link_key uuid,op text,terms jsonb)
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
 AND (member->>'checkpoint')::int=l.checkpoint AND o.checkpoint=l.checkpoint AND o.active AND o.ends_at>clock_timestamp(),false);
 RETURN jsonb_build_object('id',l.id,'stop',s.id,'title',s.title,'outing',o.id,'meeting',o.meeting,'checkpoint',o.checkpoint,
 'reviewedCheckpoint',l.checkpoint,'meetUntil',o.meet_until,'booker',l.booker,'attendees',l.people,'myConsent',actor=ANY(l.consented),
 'consentCount',cardinality(l.consented),'receipt',l.receipt,'currentState',CASE WHEN member->>'requestId'=l.id::text THEN member->>'state' END,
 'memberCheckpoint',CASE WHEN member->>'requestId'=l.id::text THEN member->'checkpoint' END,
 'wholePartyApproved',coalesce(authorized AND member->>'state' IN ('checked_in','approved'),false));
END $$;

-- A generic host approval may not bypass the named party's review.
CREATE OR REPLACE FUNCTION public.roam_command_access(o public.roam_occurrences,p_actor uuid,op text,subject uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE l public.roam_trip_links;
BEGIN
 IF op IN ('approve','offer','unpublish','pause','open','end','move','revoke_cohost','start','enable_waitlist','disable_waitlist') THEN
  IF (op IN ('revoke_cohost','unpublish') AND p_actor<>o.host_id) OR NOT(p_actor=o.host_id OR p_actor=ANY(o.cohosts)) THEN RETURN '{"error":"forbidden"}'; END IF;
 ELSIF op NOT IN ('request','waitlist','resize','accept_move','take_offer','withdraw','checkin') OR subject<>p_actor THEN RETURN '{"error":"forbidden"}'; END IF;
 IF op IN ('approve','offer') AND (NOT public.roam_can_view(o,subject) OR authz.is_blocked(p_actor,subject)) THEN RETURN '{"error":"not_found"}'; END IF;
 IF op IN ('approve','offer','take_offer','resize','accept_move','checkin') THEN
  SELECT link.* INTO l FROM public.roam_parties p JOIN public.roam_trip_links link ON link.id=p.request_id AND link.booker=p.booker_id AND link.outing_id=p.outing_id
   WHERE p.outing_id=o.id AND p.booker_id=subject;
  IF FOUND AND (op='resize' OR NOT l.people<@l.consented OR l.checkpoint<>o.checkpoint OR NOT public.roam_trip_scope(l)) THEN RETURN '{"error":"party_review_required"}'; END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION public.roam_trip_panel(actor uuid,trip_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH allowed AS (SELECT t.* FROM public.trips t WHERE id=trip_key AND (owner_id=actor OR EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=t.id AND m.user_id=actor AND m.status='accepted'))),
 choices AS (SELECT s.id stop,s.title,s.version,o.id outing,o.activity,o.meeting,o.checkpoint,o.starts_at,o.ends_at FROM allowed t JOIN public.trip_plan_items s ON s.trip_id=t.id
 JOIN public.roam_occurrences o ON o.venue=s.place_id AND o.published AND o.active AND o.admissions_open
 WHERE clock_timestamp()<least(o.ends_at,o.meet_until,o.request_until) AND o.starts_at>=s.starts_at AND o.ends_at<=s.ends_at
 AND public.roam_trip_scope(ROW(NULL,s.id,s.version,o.id,o.checkpoint,actor,ARRAY[actor],'{}',NULL)::public.roam_trip_links)
 ORDER BY o.starts_at,o.id,s.id LIMIT 30)
 SELECT CASE WHEN EXISTS(SELECT FROM allowed) THEN jsonb_build_object('choices',coalesce((SELECT jsonb_agg(to_jsonb(c)) FROM choices c),'[]'),
 'links',coalesce((SELECT jsonb_agg(l.id ORDER BY l.id) FROM public.roam_trip_links l JOIN public.trip_plan_items s ON s.id=l.stop_id
 WHERE s.trip_id=trip_key AND actor=ANY(l.people) AND public.roam_trip_scope(l)),'[]')) ELSE '{"error":"not_found"}'::jsonb END
$$;
REVOKE ALL ON FUNCTION public.roam_trip_panel(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_trip_panel(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.roam_trip_scope(public.roam_trip_links),public.roam_trip_action(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.roam_trip_action(uuid,uuid,text,jsonb) TO service_role;
COMMIT;
