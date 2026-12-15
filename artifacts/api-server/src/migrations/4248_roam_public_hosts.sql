BEGIN;
CREATE TABLE public.roam_cohost_invites(
 id uuid PRIMARY KEY, outing uuid NOT NULL REFERENCES public.roam_occurrences ON DELETE CASCADE,
 recipient uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE, checkpoint integer NOT NULL,
 state text NOT NULL CHECK(state IN ('pending','accepted','closed')));
CREATE UNIQUE INDEX roam_one_pending_cohost ON public.roam_cohost_invites(outing,recipient) WHERE state='pending';
ALTER TABLE public.roam_cohost_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_cohost_invites FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.roam_host_invites(actor uuid,outing_id uuid,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE o public.roam_occurrences;i public.roam_cohost_invites;target uuid;op text:=terms->>'action';
BEGIN
 IF op='list' THEN
  RETURN jsonb_build_object('invites',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',inv.id,'outing',r.id,'meeting',r.meeting,'checkpoint',r.checkpoint,'handle',p.handle,'mine',inv.recipient=actor) ORDER BY r.starts_at,inv.id),'[]')
  FROM public.roam_cohost_invites inv JOIN public.roam_occurrences r ON r.id=inv.outing JOIN public.profiles p ON p.id=inv.recipient
  WHERE (inv.recipient=actor OR r.host_id=actor) AND r.active AND r.ends_at>statement_timestamp() AND r.published AND r.checkpoint=inv.checkpoint AND inv.state='pending'
  AND public.roam_public_source(r.source_post,r.venue,r.host_id,inv.recipient) AND public.roam_public_source(r.source_post,r.venue,r.host_id,actor)));
 END IF;
 SELECT * INTO o FROM public.roam_occurrences WHERE id=outing_id FOR UPDATE;
 IF NOT FOUND OR o.moment_id IS NOT NULL OR NOT o.published OR NOT o.active OR o.ends_at<=clock_timestamp()
 OR NOT public.roam_public_source(o.source_post,o.venue,o.host_id,actor) THEN RETURN '{"error":"not_found"}'; END IF;
 IF o.checkpoint<>(terms->>'checkpoint')::integer THEN RETURN '{"error":"review_selection_again"}';END IF;
 IF op='invite' THEN
  IF actor<>o.host_id THEN RETURN '{"error":"forbidden"}';END IF;
  SELECT id INTO target FROM public.profiles WHERE lower(handle)=lower(terms->>'handle') AND account_status='active';
  IF target IS NULL OR target=o.host_id OR target=ANY(o.cohosts) OR NOT public.roam_public_source(o.source_post,o.venue,o.host_id,target) THEN RETURN '{"error":"not_found"}';END IF;
  UPDATE public.roam_cohost_invites SET state='closed' WHERE outing=o.id AND recipient=target AND state='pending' AND checkpoint<>o.checkpoint;
  INSERT INTO public.roam_cohost_invites VALUES((terms->>'id')::uuid,o.id,target,o.checkpoint,'pending') ON CONFLICT DO NOTHING;
  SELECT * INTO i FROM public.roam_cohost_invites WHERE outing=o.id AND recipient=target AND checkpoint=o.checkpoint AND state='pending';
  IF NOT FOUND THEN RETURN '{"error":"key_conflict"}';END IF;
  RETURN jsonb_build_object('id',i.id,'state',i.state);
 END IF;
 SELECT * INTO i FROM public.roam_cohost_invites WHERE id=(terms->>'id')::uuid AND outing=o.id AND checkpoint=o.checkpoint FOR UPDATE;
 IF NOT FOUND OR (actor<>i.recipient AND actor<>o.host_id) THEN RETURN '{"error":"not_found"}';END IF;
 IF op='close' AND i.state IN ('pending','closed') THEN UPDATE public.roam_cohost_invites SET state='closed' WHERE id=i.id;RETURN '{"state":"closed"}';END IF;
 IF op='accept' AND actor=i.recipient AND i.state='accepted' AND actor=ANY(o.cohosts) THEN RETURN '{"state":"accepted"}';END IF;
 IF op<>'accept' OR actor<>i.recipient OR i.state<>'pending' OR EXISTS(SELECT FROM public.roam_parties party WHERE party.outing_id=o.id AND (booker_id=actor OR EXISTS(SELECT FROM public.roam_trip_links l WHERE l.id=party.request_id AND actor=ANY(l.people))) AND state IN ('pending','approved','held','reconfirm','checked_in','waitlisted')) THEN RETURN '{"error":"review_selection_again"}';END IF;
 UPDATE public.roam_occurrences SET cohosts=array_append(cohosts,actor) WHERE id=o.id AND NOT actor=ANY(cohosts);
 UPDATE public.roam_cohost_invites SET state='accepted' WHERE id=i.id;
 RETURN '{"state":"accepted"}';
END $$;
CREATE OR REPLACE FUNCTION public.roam_my_public_outings(actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('outings',coalesce(jsonb_agg(public.roam_read_admission(o.id,actor) ORDER BY o.starts_at DESC,o.id),'[]')) FROM
 (SELECT o.* FROM public.roam_occurrences o WHERE o.moment_id IS NULL AND (o.host_id=actor OR actor=ANY(o.cohosts) OR EXISTS
 (SELECT FROM public.roam_parties p WHERE p.outing_id=o.id AND p.booker_id=actor)) AND public.roam_can_view(o,actor)
 ORDER BY o.starts_at DESC,o.id LIMIT 50) o
$$;
CREATE FUNCTION public.roam_find_venues(actor uuid,query_text text,city_key text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('places',coalesce(jsonb_agg(to_jsonb(v)),'[]')) FROM
 (SELECT DISTINCT p.id,p.name,p.city FROM public.places p JOIN public.roam_occurrences o ON o.venue=p.id AND o.published
 WHERE (city_key IS NULL OR lower(btrim(p.city))=lower(btrim(city_key))) AND strpos(lower(p.name),lower(btrim(query_text)))>0
 AND public.roam_public_source(o.source_post,p.id,o.host_id,actor) ORDER BY p.name,p.city,p.id LIMIT 20) v
$$;
REVOKE ALL ON FUNCTION public.roam_host_invites(uuid,uuid,jsonb),public.roam_find_venues(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.roam_host_invites(uuid,uuid,jsonb),public.roam_find_venues(uuid,text,text) TO service_role;
COMMIT;
