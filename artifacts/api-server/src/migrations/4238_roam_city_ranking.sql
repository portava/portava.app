BEGIN;
-- Only the model importer and trusted public evidence producer write these inputs.
CREATE TABLE public.roam_city_models(city text PRIMARY KEY, payload text NOT NULL, checksum text NOT NULL,
 starts_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, tick_seconds integer NOT NULL CHECK(tick_seconds>0),
 CHECK(starts_at<expires_at AND checksum=encode(sha256(convert_to(payload,'UTF8')),'hex')));
CREATE TABLE public.roam_public_signals(viewer uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,post_id uuid NOT NULL REFERENCES public.posts ON DELETE CASCADE,
 source_revision timestamptz NOT NULL,valid_from timestamptz NOT NULL,valid_until timestamptz NOT NULL,
 semantic float8 NOT NULL CHECK(semantic BETWEEN 0 AND 1),moment float8 NOT NULL CHECK(moment BETWEEN 0 AND 1),
 evidence float8 NOT NULL CHECK(evidence BETWEEN 0 AND 1),alignment float8 CHECK(alignment BETWEEN 0 AND 1),
 PRIMARY KEY(viewer,post_id),CHECK(valid_from<valid_until));
CREATE TABLE public.roam_first_displays(city text NOT NULL,outing_id uuid NOT NULL REFERENCES public.roam_occurrences ON DELETE CASCADE,at_time timestamptz NOT NULL);
CREATE INDEX roam_first_displays_window ON public.roam_first_displays(city,at_time,outing_id);
ALTER TABLE public.roam_city_models ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roam_public_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roam_first_displays ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_city_models,public.roam_public_signals,public.roam_first_displays FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.roam_city_source(o public.roam_occurrences,actor uuid,t timestamptz)
RETURNS SETOF public.roam_public_signals LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT sig.* FROM public.posts p JOIN public.roam_public_signals sig ON sig.post_id=p.id
 WHERE p.id=o.source_post AND sig.viewer=actor AND sig.source_revision=p.updated_at AND t>=sig.valid_from AND t<sig.valid_until
$$;
REVOKE ALL ON FUNCTION public.roam_city_source(public.roam_occurrences,uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.roam_city_head(h jsonb,features float8[]) RETURNS float8 LANGUAGE sql IMMUTABLE STRICT
SET search_path=pg_catalog AS $$
 SELECT 1/(1+exp(-greatest(-700::float8,least(700::float8,(h->'theta'->>0)::float8+
 sum((h->'theta'->>i)::float8*(features[i]-(h->'mean'->>(i-1))::float8)/(h->'scale'->>(i-1))::float8 ORDER BY i))))) FROM generate_subscripts(features,1) i
$$;
CREATE FUNCTION public.roam_ranked_city_panel(actor uuid,city_key text,qty integer,place_key uuid,prefer_available boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE model public.roam_city_models; m jsonb;t timestamptz;cards jsonb;city_name text:=lower(btrim(city_key));
BEGIN
 SELECT * INTO model FROM public.roam_city_models WHERE city=city_name FOR SHARE;
 t:=clock_timestamp();
 IF qty<1 OR qty IS NULL OR nullif(city_name,'') IS NULL THEN RETURN '{"error":"invalid_selection"}'; END IF;
 IF model.city IS NOT NULL AND model.starts_at<=t AND t<model.expires_at THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(city_name,4061)); t:=clock_timestamp();
  IF t<model.expires_at THEN
   m:=model.payload::jsonb;
   DELETE FROM public.roam_first_displays WHERE city=city_name AND at_time<=t-make_interval(secs=>16.0*model.tick_seconds);
  END IF;
 END IF;
 DELETE FROM public.roam_reviewed_cards WHERE token IN (SELECT token FROM public.roam_reviewed_cards WHERE used_key IS NULL AND expires_at<=t ORDER BY expires_at LIMIT 64 FOR UPDATE SKIP LOCKED);
 WITH catalog AS MATERIALIZED (
 SELECT o.id,o.venue,s.semantic q,s.moment moment_score,s.evidence d
 FROM public.roam_occurrences o JOIN public.places v ON v.id=o.venue JOIN public.posts p ON p.id=o.source_post
 CROSS JOIN LATERAL public.roam_city_source(o,actor,t) s
 WHERE m IS NOT NULL AND o.published AND lower(v.city)=city_name AND NOT EXISTS(SELECT FROM public.user_mutes mu WHERE mu.muter_id=actor AND mu.muted_id=o.host_id AND mu.mute_types && ARRAY['all','posts']) AND (place_key IS NULL OR v.id=place_key) AND public.roam_public_source(p.id,v.id,o.host_id,actor)
 ), eligible AS MATERIALIZED (
 SELECT o.*,w.request_until AS rq,w.meet_until AS mt,w.grant_id,w.remaining,v.city,v.name,
 s.semantic AS q,s.moment AS moment_score,s.evidence AS d,s.alignment AS a,
 extract(epoch FROM o.ends_at-o.starts_at)::float8 span,
 (SELECT count(*) FROM public.roam_first_displays f WHERE f.city=city_name AND f.outing_id=o.id) displays
 FROM public.roam_occurrences o JOIN public.places v ON v.id=o.venue JOIN public.posts post ON post.id=o.source_post
 LEFT JOIN LATERAL public.roam_city_source(o,actor,t) s ON m IS NOT NULL
 CROSS JOIN LATERAL public.roam_panel_window(o,t) w
 WHERE lower(v.city)=city_name AND (place_key IS NULL OR v.id=place_key) AND o.published AND public.roam_can_view(o,actor)
 AND NOT EXISTS(SELECT FROM public.user_mutes mu WHERE mu.muter_id=actor AND mu.muted_id=o.host_id AND mu.mute_types && ARRAY['all','posts'])
 AND o.host_id<>actor AND o.active AND o.started AND o.admissions_open AND o.allow_late AND o.starts_at<=t AND t<least(w.request_until,w.meet_until,o.ends_at)
 AND qty<=w.remaining AND NOT EXISTS(SELECT FROM public.roam_parties p WHERE p.outing_id=o.id AND p.booker_id=actor AND
 (p.state IN ('approved','checked_in') OR (p.state IN ('pending','held','reconfirm','waitlisted') AND p.deadline>t)))
 ), features AS (
 SELECT e.*, (e.q IS NOT NULL)::int has,(e.a IS NOT NULL)::int known,(n>0)::int same_peer,(k>0)::int other_peer,
 coalesce(e.q,.5) q0,coalesce(e.moment_score,.5) m0,coalesce(e.d,.5) d0,
 (sq+pq)/(n+1) qs,(sm+pm)/(n+1) ms,(sd+pd)/(n+1) ds,
 (oq+pq)/(k+1) qo,(om+pm)/(k+1) mo,(od+pd)/(k+1) do_,
 least(1,greatest(0,extract(epoch FROM e.mt-t)/span)) meet,
 least(1,greatest(0,extract(epoch FROM (CASE WHEN grant_id IS NULL THEN decision_until ELSE mt END)-t)/span)) decision,
 least(1,greatest(0,extract(epoch FROM mt-greatest(t,CASE WHEN grant_id IS NULL THEN decision_until ELSE mt END))/span)) slack
 FROM eligible e CROSS JOIN LATERAL (
 SELECT count(*) FILTER(WHERE peer.venue=e.venue) n,count(*) FILTER(WHERE peer.venue<>e.venue) k,
 coalesce(avg(peer.q),.5) pq,coalesce(avg(peer.moment_score),.5) pm,coalesce(avg(peer.d),.5) pd,
 coalesce(sum(peer.q) FILTER(WHERE peer.venue=e.venue),0) sq,coalesce(sum(peer.moment_score) FILTER(WHERE peer.venue=e.venue),0) sm,coalesce(sum(peer.d) FILTER(WHERE peer.venue=e.venue),0) sd,
 coalesce(sum(peer.q) FILTER(WHERE peer.venue<>e.venue),0) oq,coalesce(sum(peer.moment_score) FILTER(WHERE peer.venue<>e.venue),0) om,coalesce(sum(peer.d) FILTER(WHERE peer.venue<>e.venue),0) od
 FROM catalog peer WHERE peer.id<>e.id) peers
 ), scored AS (
 SELECT f.*,coalesce((m->'support'->>concat_ws(':',has,(place_key IS NOT NULL)::int,0,1,same_peer,other_peer))::bigint,0)>=8 supported,
 public.roam_city_head(m->'heads'->'completion',ARRAY[least(qty-1,4)/4.0,meet,decision,slack,least(meet,.30),least(decision,.20),has,q0,m0,d0,1,same_peer,other_peer,(1+qs-qo)/2,(1+ms-mo)/2]::float8[])*
 public.roam_city_head(m->'heads'->'yes_given_response',ARRAY[has,known,q0,m0,d0,coalesce(a,.5),abs(q0-m0),(q0-.5)*(m0-.5),1,same_peer,other_peer,qs,ms,ds,qo,mo,do_,(1+qs-qo)/2,(1+ms-mo)/2,(q0-qs)*has,(m0-ms)*has]::float8[]) utility
 FROM features f), grants AS (
 SELECT s.*,bool_and(supported) OVER() use_model,
 prefer_available AND count(*) OVER()>1 AND bool_and(coalesce((creation_terms->>'allowAvailabilitySort')::bool,false)) OVER() use_hint FROM scored s
 ), slate AS (
 SELECT g.*,CASE WHEN use_model AND use_hint THEN greatest(0,coalesce((
 SELECT sum(p.party) FROM public.roam_parties p WHERE p.outing_id=g.id AND p.state='pending'
 AND p.checkpoint=g.checkpoint AND p.deadline>t AND p.party<=g.remaining),0)-(g.remaining-qty))::float8/(g.remaining-qty+1) ELSE 0 END hint
 FROM grants g
 ), chosen AS (
 SELECT *,row_number() OVER(ORDER BY CASE WHEN use_model THEN utility/(1+least(4,displays/3)/3.0)/(CASE WHEN use_hint THEN 1+hint ELSE 1 END) END DESC NULLS LAST,id) pos FROM slate
 ), issued AS (
 INSERT INTO public.roam_reviewed_cards(outing_id,viewer,party,checkpoint,venue,city,expires_at,lane,grant_id)
 SELECT id,actor,qty,checkpoint,venue,city,least(rq,mt),CASE WHEN grant_id IS NULL THEN 'city' ELSE 'final' END,grant_id FROM chosen WHERE pos<=2 RETURNING token,outing_id),
 recorded AS (INSERT INTO public.roam_first_displays SELECT city_name,id,t FROM chosen WHERE pos=1 AND m IS NOT NULL)
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'card',i.token,'party',qty,'checkpoint',c.checkpoint,'meeting',c.meeting,'meetUntil',c.mt,'requestUntil',c.rq,'venue',c.venue,'place',c.name,'city',c.city,'remaining',c.remaining,'startsAt',c.starts_at,'endsAt',c.ends_at,'activity',c.activity) ORDER BY c.pos),'[]') INTO cards FROM chosen c JOIN issued i ON i.outing_id=c.id;
 RETURN jsonb_build_object('cards',cards);
END $$;
REVOKE ALL ON FUNCTION public.roam_city_head(jsonb,float8[]),public.roam_ranked_city_panel(uuid,text,integer,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.roam_ranked_city_panel(uuid,text,integer,uuid,boolean) TO service_role;
-- Normalized viewer signals are supplied by the ranking owner, never by feed JSON.
INSERT INTO public.feature_flags(flag,enabled) VALUES('roam_v2_for_you_enabled',false) ON CONFLICT DO NOTHING;
CREATE TABLE public.roam_feed_facts(viewer uuid REFERENCES public.profiles ON DELETE CASCADE,post_id uuid REFERENCES public.posts ON DELETE CASCADE,
 source_revision timestamptz NOT NULL,starts_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,outing uuid REFERENCES public.roam_occurrences ON DELETE CASCADE,
 interest float8 NOT NULL CHECK(interest BETWEEN 0 AND 1),value float8 NOT NULL CHECK(value BETWEEN 0 AND 1),affinity float8 NOT NULL CHECK(affinity BETWEEN 0 AND 1),
 destination float8 NOT NULL CHECK(destination BETWEEN 0 AND 1),freshness float8 NOT NULL CHECK(freshness BETWEEN 0 AND 1),hide float8 NOT NULL CHECK(hide BETWEEN 0 AND 1),
 scope_city text, new_contributor boolean NOT NULL DEFAULT false, explore_priority float8 NOT NULL DEFAULT 0,
 PRIMARY KEY(viewer,post_id),CHECK(starts_at<expires_at));
ALTER TABLE public.roam_feed_facts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_feed_facts FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
