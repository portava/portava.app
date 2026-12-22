BEGIN;
-- A place or a themed Trail is not itself a priced activity. The reviewer
-- binds one fixed-location visit to the current native object and place.
CREATE TABLE public.discovery_menu_visits (
 kind text NOT NULL CHECK (kind IN ('place','trail','roam')), object_id uuid NOT NULL,
 place_id uuid NOT NULL REFERENCES public.places(id) ON DELETE CASCADE,
 object_version timestamptz NOT NULL, place_version timestamptz NOT NULL,
 revision bigint NOT NULL CHECK(revision>0), terms jsonb NOT NULL,
 PRIMARY KEY(kind,object_id), CHECK(kind<>'place' OR object_id=place_id)
);
CREATE INDEX discovery_menu_visits_place ON public.discovery_menu_visits(place_id);
ALTER TABLE public.discovery_menu_visits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discovery_menu_visits FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.discovery_menu_visits TO service_role;

-- Roam keeps its tables private even to the API role. Ask its source and
-- seat owners for just the public occurrence projection needed by retrieval.
CREATE FUNCTION public.discovery_roam_visit(p_id uuid,p_viewer uuid,p_now bigint)
RETURNS TABLE(host_id uuid,place_id uuid,version timestamptz,checkpoint integer,remaining bigint,starts_s bigint,ends_s bigint,active_party boolean)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT o.host_id,o.venue,p.updated_at,o.checkpoint,w.remaining,ceil(extract(epoch FROM o.starts_at))::bigint,
 floor(extract(epoch FROM o.ends_at))::bigint,
 EXISTS(SELECT FROM public.roam_parties rp WHERE rp.outing_id=o.id AND rp.booker_id=p_viewer AND
   (rp.state IN ('approved','checked_in') OR (rp.state IN ('pending','held','reconfirm','waitlisted') AND rp.deadline>to_timestamp(p_now))))
 FROM public.roam_occurrences o JOIN public.posts p ON p.id=o.source_post
 CROSS JOIN LATERAL public.roam_panel_window(o,to_timestamp(p_now)) w
 WHERE o.id=p_id AND o.moment_id IS NULL AND o.published AND o.active AND o.admissions_open
 AND (NOT o.started OR o.allow_late) AND to_timestamp(p_now)<least(w.request_until,w.meet_until,o.ends_at)
 AND NOT EXISTS(SELECT FROM public.post_hides h WHERE h.user_id=p_viewer AND h.post_id=p.id)
 AND NOT EXISTS(SELECT FROM public.user_mutes m WHERE m.muter_id=p_viewer AND m.muted_id=o.host_id AND m.mute_types && ARRAY['all','posts'])
 AND public.roam_public_source(o.source_post,o.venue,o.host_id,p_viewer)
$$;
REVOKE ALL ON FUNCTION public.discovery_roam_visit(uuid,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.discovery_roam_visit(uuid,uuid,bigint) TO service_role;

CREATE FUNCTION public.publish_discovery_menu_visit(p_actor uuid,p_kind text,p_object uuid,p_command uuid,p jsonb)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
 prior public.event_menu_publications;
 fp bytea:=sha256(convert_to(jsonb_build_array('visit',p_actor,p_kind,p_object,p)::text,'UTF8'));
 place_key uuid:=(p->>'place')::uuid;
 place_version timestamptz; object_version timestamptz;
 observed bigint:=(p->>'observed_s')::bigint; deadline bigint:=(p->>'until_s')::bigint;
 t bigint:=floor(extract(epoch FROM statement_timestamp()));
BEGIN
 IF NOT EXISTS(SELECT FROM public.profiles WHERE id=p_actor AND role='admin' AND account_status='active') THEN RETURN 'forbidden'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_command::text,4084));
 SELECT * INTO prior FROM public.event_menu_publications WHERE command_id=p_command;
 IF FOUND THEN RETURN CASE WHEN prior.fingerprint=fp THEN 'replayed' ELSE 'conflict' END; END IF;
 SELECT updated_at INTO place_version FROM public.places WHERE id=place_key AND status='active' AND merged_into_place_id IS NULL;
 IF p_kind='place' AND place_key=p_object THEN object_version:=place_version;
 ELSIF p_kind='roam' THEN
   SELECT r.version INTO object_version FROM public.discovery_roam_visit(p_object,p_actor,t) r
   WHERE r.place_id=place_key AND r.checkpoint=(p->>'checkpoint')::int
   AND r.starts_s<=(p->>'available_from_s')::bigint AND (p->>'available_until_s')::bigint<=r.ends_s;
 ELSIF p_kind='trail' THEN
   SELECT updated_at INTO object_version FROM public.trails WHERE id=p_object AND place_scope=place_key
     AND review_state='approved' AND lifecycle_status='active';
 ELSE RETURN 'invalid'; END IF;
 IF place_version IS NULL OR object_version IS NULL OR place_version IS DISTINCT FROM (p->>'place_revision')::timestamptz
   OR object_version IS DISTINCT FROM (p->>'object_revision')::timestamptz THEN RETURN 'conflict'; END IF;
 IF deadline<=t THEN RETURN 'expired'; END IF;
 IF observed>t OR observed<floor(extract(epoch FROM greatest(place_version,object_version))) THEN RETURN 'invalid'; END IF;
 INSERT INTO public.discovery_menu_visits AS v VALUES(p_kind,p_object,place_key,object_version,place_version,(p->>'revision')::bigint,p)
 ON CONFLICT(kind,object_id) DO UPDATE SET place_id=excluded.place_id,object_version=excluded.object_version,
 place_version=excluded.place_version,revision=excluded.revision,terms=excluded.terms
 WHERE v.revision<excluded.revision AND (v.terms->>'observed_s')::bigint<=observed;
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 INSERT INTO public.event_menu_publications(command_id,kind,actor,fingerprint,resource_key,source_receipt)
 VALUES(p_command,'visit',p_actor,fp,p_kind||'/'||p_object::text,p->>'receipt');
 RETURN 'published';
END; $$;

CREATE FUNCTION public.read_discovery_menu_shadow(p_viewer uuid,p_device uuid,p_surface text,p_trip uuid,p_city text,p_now bigint,
 p_channel_limit integer DEFAULT 128,p_pool_limit integer DEFAULT 256)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
WITH base AS MATERIALIZED (
 SELECT public.read_event_menu_shadow(p_viewer,p_device,p_surface,p_trip,p_city,'{}','{}',p_now) j
 WHERE p_channel_limit BETWEEN 1 AND 1024 AND p_pool_limit BETWEEN 1 AND 256
), ctx AS MATERIALIZED (
 SELECT c.* FROM base JOIN public.event_menu_contexts c ON c.id=(j#>>'{context,request_id}')::uuid
 JOIN public.profiles u ON u.id=c.viewer AND u.account_status='active'
 JOIN public.places origin ON origin.id=c.origin AND origin.status='active' AND origin.merged_into_place_id IS NULL
 WHERE public.canonical_place_is_visible(c.origin) AND lower(origin.city)=lower(c.city)
 AND NOT EXISTS(SELECT FROM public.user_account_states a WHERE a.user_id=p_viewer AND a.state IN ('suspended','banned')
 AND (a.expires_at IS NULL OR a.expires_at>to_timestamp(p_now)))
 AND (c.trip IS NULL OR EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=c.trip AND m.user_id=p_viewer
   AND m.status='accepted' AND m.role IN ('owner','member') AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only'))
), offers AS (
 SELECT e.id,'outing' kind,s.place_id,e.host_id creator,s.categories,s.quality_bp,s.exposures,e.updated_at version,
   ARRAY['nearby','interest','emerging','curated'] channels,s.receipt,jsonb_build_array(e.updated_at,s.revision,s.receipt) guard,NULL::bigint native_capacity
 FROM ctx c JOIN public.events e ON lower(e.city)=lower(c.city) JOIN public.event_menu_source_terms s
 ON s.event_id=e.id AND s.event_updated_at=e.updated_at AND s.observed_s<=p_now AND p_now<s.until_s
 WHERE e.state='open' AND e.ends_at>e.starts_at AND NOT e.rsvp_closed
 AND (e.visibility='public' OR (e.visibility='friends_only' AND (e.host_id=p_viewer OR EXISTS(SELECT FROM public.user_friendships f
 WHERE (f.user_a,f.user_b) IN ((p_viewer,e.host_id),(e.host_id,p_viewer))))))
 -- Gated Events require their specialist admission check. Never broaden that audience in discovery.
 AND e.age_min IS NULL AND e.age_max IS NULL AND coalesce(e.trust_score_min,0)=0 AND NOT coalesce(e.verified_only,false)
 AND NOT EXISTS(SELECT FROM public.event_roles b WHERE b.event_id=e.id AND b.user_id=p_viewer AND b.role='banned')
 AND (e.price_type='free' OR (e.price_type='external' AND s.quoted_minor IS NOT NULL AND s.quoted_currency=c.currency AND s.quoted_party=c.party))
 UNION ALL
 SELECT v.object_id,v.kind,v.place_id,coalesce(r.host_id,t.created_by),ARRAY(SELECT jsonb_array_elements_text(v.terms->'categories')),
 (v.terms->>'quality_bp')::int,(v.terms->>'exposures')::bigint,v.object_version,ARRAY(SELECT jsonb_array_elements_text(v.terms->'channels')),v.terms->>'receipt',
 jsonb_build_array(v.object_version,v.place_version,v.revision,v.terms->>'receipt',r.checkpoint),r.remaining
 FROM ctx c JOIN public.places pl ON lower(pl.city)=lower(c.city)
 JOIN public.discovery_menu_visits v ON v.place_id=pl.id AND v.place_version=pl.updated_at
 LEFT JOIN public.trails t ON v.kind='trail' AND t.id=v.object_id AND t.place_scope=pl.id
 LEFT JOIN LATERAL public.discovery_roam_visit(CASE WHEN v.kind='roam' THEN v.object_id END,p_viewer,p_now) r ON v.kind='roam'
 WHERE (v.kind='place' OR (v.kind='roam' AND NOT r.active_party AND r.host_id<>p_viewer AND r.version=v.object_version AND r.place_id=v.place_id
 AND r.checkpoint=(v.terms->>'checkpoint')::int AND r.starts_s<=(v.terms->>'available_from_s')::bigint
 AND (v.terms->>'available_until_s')::bigint<=r.ends_s) OR (t.review_state='approved' AND t.lifecycle_status='active' AND (t.destination IS NULL OR lower(t.destination)=lower(c.city)) AND t.updated_at=v.object_version))
 AND (v.terms->>'observed_s')::bigint<=p_now AND p_now<(v.terms->>'until_s')::bigint
 AND (v.terms->>'party')::int=c.party AND v.terms->>'currency'=c.currency
), scoped AS MATERIALIZED (
 SELECT o.* FROM offers o JOIN public.places pl ON pl.id=o.place_id CROSS JOIN ctx c
 WHERE lower(pl.city)=lower(c.city) AND pl.status='active' AND pl.merged_into_place_id IS NULL
 AND public.canonical_place_is_visible(pl.id)
 AND NOT EXISTS(SELECT FROM public.hidden_gems g WHERE public.roam_gem_place_key(g)=pl.id AND g.sensitivity_level IS DISTINCT FROM 'public')
 AND NOT (o.id=ANY(c.hidden_ids)) AND NOT EXISTS(SELECT FROM public.event_menu_private_hides h WHERE h.viewer=c.viewer AND h.event=o.id)
 AND (o.creator IS NULL OR (EXISTS(SELECT FROM public.profiles u WHERE u.id=o.creator AND u.account_status='active')
 AND NOT EXISTS(SELECT FROM public.user_account_states a WHERE a.user_id=o.creator AND a.state IN ('suspended','banned')
 AND (a.expires_at IS NULL OR a.expires_at>to_timestamp(p_now)))
 AND NOT EXISTS(SELECT FROM public.blocks b WHERE (b.blocker_id,b.blocked_id) IN ((c.viewer,o.creator),(o.creator,c.viewer)))))
), identities AS (SELECT id,count(*) n FROM scoped GROUP BY id),
canonical AS MATERIALIZED (
 SELECT o.*,CASE WHEN weights.total=0 THEN 5000 ELSE 10000*weights.matched/weights.total END affinity,weights.total,
 encode(sha256(convert_to(replace(jsonb_build_array('rumazi-pde/1.0.0',p_viewer,p_now/86400,o.id)::text,', ',','),'UTF8')),'hex') tie
 FROM scoped o JOIN identities k ON k.id=o.id AND k.n=1 CROSS JOIN ctx c
 CROSS JOIN LATERAL (SELECT coalesce(sum(value::int),0) total,coalesce(sum(value::int) FILTER(WHERE key=ANY(o.categories)),0) matched
 FROM jsonb_each_text(c.interests)) weights
), hits AS (
 SELECT o.id,ch.name,ch.idx,row_number() OVER(PARTITION BY ch.idx ORDER BY o.affinity DESC,o.quality_bp DESC,o.tie,o.id) pos
 FROM canonical o CROSS JOIN (VALUES ('nearby',1),('interest',2),('emerging',4),('curated',5)) ch(name,idx)
 WHERE ch.name=ANY(o.channels) AND (ch.name<>'interest' OR o.total=0 OR o.affinity>0) AND (ch.name<>'emerging' OR o.exposures<20)
), ordered AS (
 SELECT id,min((pos-1)*5+idx) first_hit FROM hits WHERE pos<=p_channel_limit GROUP BY id
), picked AS MATERIALIZED (
 SELECT o.*,r.first_hit FROM ordered r JOIN canonical o USING(id) ORDER BY r.first_hit LIMIT p_pool_limit
), event_args AS (
 SELECT coalesce(array_agg(id ORDER BY first_hit),'{}') ids,coalesce(jsonb_object_agg(id,version),'{}') versions FROM picked WHERE kind='outing'
), snapshot AS MATERIALIZED (
 SELECT public.read_event_menu_shadow(p_viewer,p_device,p_surface,p_trip,p_city,ids,versions,p_now) j FROM event_args
), material AS (
 SELECT (item->>'candidate_id')::uuid id,item FROM snapshot CROSS JOIN LATERAL jsonb_array_elements(j->'candidates') item
 UNION ALL
 SELECT o.id,jsonb_build_object('candidate_id',o.id,'kind',CASE WHEN o.kind='roam' THEN 'outing' ELSE o.kind END,'creator_id',o.creator,'place_id',o.place_id,
 'trail_id',CASE WHEN o.kind='trail' THEN o.id END,'city_id',lower(c.city),'categories',v.terms->'categories',
 'cost_minor',v.terms->'cost_minor','currency',c.currency,'duration_s',v.terms->'duration_s','available_from_s',v.terms->'available_from_s',
 'available_until_s',v.terms->'available_until_s','capacity',CASE WHEN o.kind='roam' THEN to_jsonb(greatest(0,o.native_capacity)) ELSE v.terms->'capacity' END,'availability',v.terms->'availability',
 'safety',v.terms->'safety','visibility','public','allowed_viewers','[]'::jsonb,'verified_requirements',v.terms->'requirements',
 'quality_bp',o.quality_bp,'source',jsonb_build_object('revision',v.revision,'observed_s',v.terms->'observed_s','valid_until_s',v.terms->'until_s'),
 'evidence',jsonb_build_object('exposures',o.exposures,'successes',v.terms->'successes','trend_bp',v.terms->'trend_bp'))
 FROM picked o JOIN public.discovery_menu_visits v ON (v.kind,v.object_id)=(o.kind,o.id) CROSS JOIN ctx c
), measured AS (
 SELECT q.place_id,jsonb_build_object('origin_id',c.origin,'out_s',o.duration_seconds,'return_s',h.duration_seconds,
   'cost_minor',q.cost_minor,'observed_s',q.observed_s,'valid_until_s',q.until_s) AS terms
 FROM ctx c JOIN public.event_menu_route_terms q ON q.context_id=c.id
 JOIN public.route_legs o ON o.id=q.outward JOIN public.route_legs h ON h.id=q.homeward AND h.route_plan_id=o.route_plan_id
 JOIN public.route_plans p ON p.id=o.route_plan_id AND p.owner_user_id=c.viewer AND p.trip_id IS NOT DISTINCT FROM c.trip
 JOIN public.route_stops f ON f.id=o.from_stop_id AND f.route_plan_id=p.id
 JOIN public.route_stops t ON t.id=o.to_stop_id AND t.route_plan_id=p.id
 WHERE p.status IN ('draft','active') AND NOT p.is_approximated AND NOT o.is_approximated AND NOT h.is_approximated
 AND p.updated_at=q.plan_updated_at AND o.provider=q.out_provider AND h.provider=q.return_provider
 AND o.mode::text=q.out_mode AND h.mode::text=q.return_mode
 AND nullif(btrim(o.provider),'') IS NOT NULL AND lower(btrim(o.provider))<>'approximated'
 AND nullif(btrim(h.provider),'') IS NOT NULL AND lower(btrim(h.provider))<>'approximated'
 AND f.source_type='place' AND t.source_type='place' AND f.source_id=c.origin::text AND t.source_id=q.place_id::text
 AND h.from_stop_id=t.id AND h.to_stop_id=f.id AND o.duration_seconds=q.out_seconds AND h.duration_seconds=q.return_seconds
 AND q.party=c.party AND q.currency=c.currency AND q.place_id IN (SELECT place_id FROM picked)
 UNION ALL SELECT q.place_id,q.terms FROM ctx c CROSS JOIN LATERAL public.event_menu_quoted_routes(c::public.event_menu_contexts) q
 WHERE q.place_id IN (SELECT place_id FROM picked)
), metadata AS (
 SELECT jsonb_build_object('truncated_channels',coalesce((SELECT jsonb_agg(name ORDER BY idx) FROM
 (SELECT DISTINCT name,idx FROM hits WHERE pos>p_channel_limit) h),'[]'),
 'pool_truncated',(SELECT count(*)>p_pool_limit FROM ordered),'conflicts',(SELECT count(*) FROM identities WHERE n>1),
 'examined',(SELECT count(*) FROM picked)) d
)
SELECT jsonb_build_object('city',p_city,'tripId',p_trip,'candidates',coalesce((SELECT jsonb_agg(m.item ORDER BY o.first_hit)
 FROM material m JOIN picked o USING(id)),'[]'),'context',(j->'context')||jsonb_build_object('routes',
 coalesce((SELECT jsonb_object_agg(place_id,terms) FROM measured),'{}')),'retrieval',metadata.d,
 'guards',coalesce((SELECT jsonb_object_agg(o.id,jsonb_build_array(o.guard,pl.updated_at,to_jsonb(q)))
 FROM picked o JOIN public.places pl ON pl.id=o.place_id LEFT JOIN public.event_menu_route_terms q ON q.context_id=c.id AND q.place_id=o.place_id),'{}'))
FROM ctx c CROSS JOIN snapshot CROSS JOIN metadata WHERE j IS NOT NULL AND (SELECT count(*) FROM material)=(SELECT count(*) FROM picked)
$$;
REVOKE ALL ON FUNCTION public.publish_discovery_menu_visit(uuid,text,uuid,uuid,jsonb),
 public.read_discovery_menu_shadow(uuid,uuid,text,uuid,text,bigint,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.publish_discovery_menu_visit(uuid,text,uuid,uuid,jsonb),
 public.read_discovery_menu_shadow(uuid,uuid,text,uuid,text,bigint,integer,integer) TO service_role;
COMMIT;
