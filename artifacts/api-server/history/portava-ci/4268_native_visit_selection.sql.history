BEGIN;
-- Preserve cascading deletion for historical Events and use each native visit's own parent for new reviews.
ALTER TABLE public.trip_group_review_requests DROP CONSTRAINT trip_group_review_requests_candidate_fkey;
ALTER TABLE public.trip_group_review_requests ADD COLUMN native_kind text GENERATED ALWAYS AS (source->>'native_kind') STORED,
 ADD COLUMN event_parent uuid GENERATED ALWAYS AS (CASE WHEN source->>'native_kind' IS NULL THEN candidate END) STORED REFERENCES public.events ON DELETE CASCADE;
ALTER TABLE public.trip_group_review_requests ADD FOREIGN KEY(native_kind,candidate) REFERENCES public.discovery_menu_visits(kind,object_id) ON DELETE CASCADE;

CREATE OR REPLACE FUNCTION public.trip_group_review_source(ctx uuid,item uuid,t bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH matches AS (SELECT jsonb_build_object('candidate',a-'evidence','route',j->'context'->'routes'->(a->>'place_id'),
   'quote',q.command_id,'outbound',q.terms->'outbound','inbound',q.terms->'inbound',
   'origin',c.origin,'ready',c.starts_s,'deadline',c.ends_s,'currency',c.currency,'party',c.party,
   'until',least(c.until_s,c.ends_s,r.until_s,(a#>>'{source,valid_until_s}')::bigint)) ||
   CASE WHEN jsonb_array_length(j->'guards'->(item::text)->0)=5 THEN
     jsonb_build_object('native_kind',v.kind,'native_guard',j->'guards'->(item::text)->0)
   ELSE '{}'::jsonb END AS payload
 FROM public.event_menu_contexts c
 CROSS JOIN LATERAL public.read_discovery_menu_shadow(c.viewer,c.device_session,c.surface,c.trip,c.city,t) j
 CROSS JOIN LATERAL jsonb_array_elements(j->'candidates') a
 JOIN public.event_menu_route_terms r ON r.context_id=ctx AND r.place_id=(a->>'place_id')::uuid
 JOIN public.route_plan_completed_quotes q ON q.plan_id=r.quote_plan AND q.binding->>'context'=ctx::text
  AND q.binding->>'place'=a->>'place_id' AND q.terms->>'receipt'=r.receipt
 LEFT JOIN public.discovery_menu_visits v ON v.object_id=item
   AND jsonb_array_length(j->'guards'->(item::text)->0)=5
   AND v.place_id=(a->>'place_id')::uuid AND (CASE v.kind WHEN 'roam' THEN 'outing' ELSE v.kind END)=a->>'kind'
 WHERE c.id=ctx AND j#>>'{context,request_id}'=ctx::text AND a->>'candidate_id'=item::text
  AND ((v.kind IS NOT NULL AND NOT EXISTS(SELECT FROM public.events e WHERE e.id=item))
    OR (jsonb_array_length(j->'guards'->(item::text)->0)=3 AND a->>'kind'='outing'
       AND NOT EXISTS(SELECT FROM public.discovery_menu_visits n WHERE n.object_id=item)))
  AND j->'context'->'routes' ? (a->>'place_id')
  AND (q.terms#>>'{outbound,seconds}')::bigint=r.out_seconds AND (q.terms#>>'{inbound,seconds}')::bigint=r.return_seconds
  AND (q.terms#>>'{outbound,fare_minor}')::bigint+(q.terms#>>'{inbound,fare_minor}')::bigint=r.cost_minor
  AND least((q.terms#>>'{outbound,until_s}')::bigint,(q.terms#>>'{inbound,until_s}')::bigint)=r.until_s
  AND q.binding->>'origin_stop'=r.origin_stop::text AND q.binding->>'visit_stop'=r.visit_stop::text
  AND (q.binding->>'origin_revision')::timestamptz=r.origin_revision AND (q.binding->>'visit_revision')::timestamptz=r.visit_revision
  AND least((q.terms#>>'{outbound,observed_s}')::bigint,(q.terms#>>'{inbound,observed_s}')::bigint)=r.observed_s
  AND q.command_id=(SELECT pub.command_id FROM public.event_menu_publications pub WHERE pub.kind='fare'
      AND pub.command_id=q.command_id AND pub.source_receipt=r.receipt))
 SELECT payload FROM matches WHERE (SELECT count(*) FROM matches)=1;
$$;

ALTER FUNCTION public.trip_group_review_members_ok(uuid,uuid,uuid[]) RENAME TO trip_group_event_members_ok;
CREATE FUNCTION public.trip_group_review_members_ok(target uuid,event_key uuid,party uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN EXISTS(SELECT FROM public.events WHERE id=event_key)
 THEN public.trip_group_event_members_ok(target,event_key,party)
 ELSE EXISTS(SELECT FROM public.discovery_menu_visits n
 JOIN public.places pl ON pl.id=n.place_id AND pl.updated_at=n.place_version AND pl.status='active' AND pl.merged_into_place_id IS NULL
 LEFT JOIN public.trails tr ON n.kind='trail' AND tr.id=n.object_id
 WHERE n.object_id=event_key AND public.canonical_place_is_visible(pl.id)
 AND NOT EXISTS(SELECT FROM public.discovery_menu_visits rival WHERE rival.object_id=n.object_id AND rival.kind<>n.kind)
 AND NOT EXISTS(SELECT FROM unnest(CASE n.kind
   WHEN 'place' THEN ARRAY['external_places_enabled']
   WHEN 'roam' THEN ARRAY['external_places_enabled','live_places_enabled','place_days_enabled','shared_moments_enabled']
   ELSE ARRAY[]::text[] END) needed
   WHERE NOT EXISTS(SELECT FROM public.feature_flags fl WHERE fl.flag=needed AND fl.enabled))
 AND NOT EXISTS(SELECT FROM public.hidden_gems g WHERE public.roam_gem_place_key(g)=pl.id AND g.sensitivity_level IS DISTINCT FROM 'public')
 AND (n.kind<>'trail' OR (tr.place_scope=pl.id AND tr.review_state='approved' AND tr.lifecycle_status='active' AND tr.updated_at=n.object_version))
 AND NOT EXISTS(SELECT FROM unnest(party) who WHERE NOT EXISTS(
   SELECT FROM public.trip_members m JOIN public.profiles u ON u.id=m.user_id AND u.account_status='active'
   LEFT JOIN LATERAL public.discovery_roam_visit(CASE WHEN n.kind='roam' THEN n.object_id END,who,
     floor(extract(epoch FROM statement_timestamp()))::bigint) outing ON true
   WHERE m.trip_id=target AND m.user_id=who AND m.status='accepted' AND m.role IN ('owner','member')
   AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only'
   AND (n.kind<>'roam' OR (outing.version=n.object_version AND outing.place_id=n.place_id
     AND outing.checkpoint=(n.terms->>'checkpoint')::int AND NOT outing.active_party AND outing.host_id<>who))
   AND NOT EXISTS(SELECT FROM public.user_account_states s WHERE s.user_id=who AND s.state IN ('banned','suspended')
     AND (s.expires_at IS NULL OR s.expires_at>statement_timestamp()))
   AND NOT EXISTS(SELECT FROM public.blocks b WHERE (b.blocker_id=who AND (b.blocked_id=ANY(party) OR b.blocked_id=tr.created_by))
     OR (b.blocked_id=who AND (b.blocker_id=ANY(party) OR b.blocker_id=tr.created_by)))))) END;
$$;

-- Preserve the existing Events command and require a typed source for a native review.
ALTER FUNCTION public.trip_group_review_action(uuid,uuid,uuid,uuid,text,jsonb) RENAME TO trip_group_review_action_4090;
CREATE FUNCTION public.trip_group_review_action(actor uuid,target uuid,device uuid,request_key uuid,operation text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb; requested text:=coalesce(p->>'kind','event');
BEGIN
 IF operation IN ('terms','open') THEN
  IF requested NOT IN ('place','trail','roam','event') OR
   ((requested='event') IS DISTINCT FROM EXISTS(SELECT FROM public.events WHERE id=(p->>'event')::uuid))
   OR (requested<>'event' AND NOT EXISTS(SELECT FROM public.discovery_menu_visits WHERE kind=requested AND object_id=(p->>'event')::uuid))
   THEN RETURN '{"error":"forbidden"}'; END IF;
 END IF;
 result:=public.trip_group_review_action_4090(actor,target,device,request_key,operation,p);
 IF operation='read' AND result ? 'request' THEN
  SELECT coalesce(native_kind,'event') INTO requested FROM public.trip_group_review_requests WHERE id=request_key;
 END IF;
 IF (operation='terms' OR (operation='read' AND result ? 'request')) AND requested<>'event' AND NOT result ? 'error' THEN
  RETURN (result - 'event') || jsonb_build_object('kind',requested,'item',result->'event','scope','fixed_location_visit');
 END IF;
 RETURN result;
END; $$;

-- A protected suggestion is only an internal shortlist entry. A successful native detail read
-- must supply its own material revision before it can issue a Trips selection.
CREATE TABLE public.trip_native_suggestions (
 response uuid NOT NULL REFERENCES public.event_menu_legacy_responses ON DELETE CASCADE,
 item uuid NOT NULL, review uuid NOT NULL REFERENCES public.event_trips_group_reviews ON DELETE CASCADE,
 envelope jsonb NOT NULL, PRIMARY KEY(response,item)
);
CREATE INDEX trip_native_suggestion_review ON public.trip_native_suggestions(review);
ALTER TABLE public.trip_native_suggestions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trip_native_suggestions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.trip_native_suggestions TO service_role;

ALTER FUNCTION public.issue_event_trips_proposals(uuid,uuid,uuid,jsonb,jsonb) RENAME TO issue_event_trips_proposals_4089;
CREATE FUNCTION public.issue_event_trips_proposals(v uuid,d uuid,b uuid,proposals jsonb,versions jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM public.issue_event_trips_proposals_4089(v,d,b,proposals,versions);
 INSERT INTO public.trip_native_suggestions(response,item,review,envelope)
 SELECT b,g.candidate,g.id,p FROM public.event_menu_legacy_responses receipt
 CROSS JOIN LATERAL jsonb_array_elements(proposals) p
 JOIN public.event_trips_group_reviews g ON g.candidate=(p->>'candidate_id')::uuid AND g.context_id=(p->>'request_id')::uuid
 JOIN public.trip_group_review_requests r ON r.id=g.owner_request AND r.native_kind IS NOT NULL
 JOIN public.event_menu_contexts c ON c.id=r.context_id AND c.viewer=v AND c.device_session=d AND c.session_id=(p->>'session_id')::uuid
 WHERE receipt.id=b AND receipt.viewer=v AND receipt.device=d AND receipt.session_id=c.session_id AND receipt.surface=c.surface
 AND receipt.trip IS NOT DISTINCT FROM c.trip AND lower(receipt.city)=lower(c.city)
 AND p->>'viewer_id'=v::text AND g.observed_s<=(p->>'issued_s')::bigint
 AND statement_timestamp()<least(receipt.expires,to_timestamp(g.expires_s),to_timestamp((p->>'expires_s')::bigint))
 AND public.trip_group_review_current(r,(p->>'issued_s')::bigint)
 ON CONFLICT DO NOTHING;
END; $$;

CREATE FUNCTION public.claim_native_trips_detail(v uuid,d uuid,k text,i uuid,version timestamptz,checkpoint integer,at_s bigint)
RETURNS uuid LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH eligible AS MATERIALIZED (
 SELECT n.*,r.context_id FROM public.trip_native_suggestions n
 JOIN public.event_menu_legacy_responses b ON b.id=n.response AND b.viewer=v AND b.device=d
 JOIN public.event_trips_group_reviews g ON g.id=n.review
 JOIN public.trip_group_review_requests r ON r.id=g.owner_request AND r.native_kind=k
 WHERE n.item=i AND at_s>=greatest(g.observed_s,(n.envelope->>'issued_s')::bigint)
 AND to_timestamp(at_s)<least(b.expires,to_timestamp(g.expires_s),to_timestamp((n.envelope->>'expires_s')::bigint))
 AND public.trip_group_review_current(r,at_s)
 AND CASE WHEN k='roam' THEN (r.source#>>'{native_guard,4}')::int=checkpoint
          ELSE (r.source#>>'{native_guard,0}')::timestamptz=version END
 ), chosen AS (
 SELECT * FROM eligible WHERE (SELECT count(DISTINCT context_id) FROM eligible)=1
 ORDER BY (envelope->>'issued_s')::bigint DESC,response LIMIT 1
 ), recorded AS (
 INSERT INTO public.event_trips_shadow_proposals(response,item,review,envelope)
 SELECT response,item,review,envelope FROM chosen ON CONFLICT DO NOTHING RETURNING response
 )
 SELECT response FROM chosen;
$$;

REVOKE ALL ON FUNCTION public.trip_group_review_members_ok(uuid,uuid,uuid[]),public.trip_group_review_action(uuid,uuid,uuid,uuid,text,jsonb),
 public.issue_event_trips_proposals(uuid,uuid,uuid,jsonb,jsonb),public.claim_native_trips_detail(uuid,uuid,text,uuid,timestamptz,integer,bigint)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_group_review_members_ok(uuid,uuid,uuid[]),public.trip_group_review_action(uuid,uuid,uuid,uuid,text,jsonb),
 public.issue_event_trips_proposals(uuid,uuid,uuid,jsonb,jsonb),public.claim_native_trips_detail(uuid,uuid,text,uuid,timestamptz,integer,bigint)
 TO service_role;
COMMIT;
