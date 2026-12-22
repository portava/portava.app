BEGIN;
-- Serialize competing publications before checking the current grant and fact lifetime.
CREATE OR REPLACE FUNCTION public.roam_receive_signals(actor uuid,post_key uuid,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE grant_until timestamptz; p public.posts; v public.places;viewer_id uuid:=(terms->>'viewer')::uuid;
 rev timestamptz:=(terms->>'sourceRevision')::timestamptz;begins timestamptz:=(terms->>'startsAt')::timestamptz;ends timestamptz:=(terms->>'expiresAt')::timestamptz;
 scores jsonb:=terms->'scores'; old_from timestamptz;stored jsonb;city_lane boolean:=terms->>'kind'='city';bind uuid:=(terms->>'outing')::uuid;
 focus_city text:=lower(nullif(btrim(terms->>'scopeCity'),''));new_author boolean:=coalesce((terms->>'newContributor')::boolean,false);priority float8:=coalesce((terms->>'explorePriority')::float8,0);
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(viewer_id::text||post_key::text||city_lane::text,4065));
 SELECT * INTO p FROM public.posts WHERE id=post_key FOR SHARE;
 SELECT * INTO v FROM public.places WHERE id=p.canonical_place_id FOR SHARE;
 SELECT expires_at INTO grant_until FROM public.roam_signal_publishers WHERE city=lower(v.city) AND principal=actor FOR SHARE;
 IF NOT FOUND OR clock_timestamp()>=grant_until
 THEN RETURN '{"error":"forbidden"}';END IF;
 IF p.updated_at IS DISTINCT FROM rev OR NOT public.roam_public_source(p.id,v.id,p.author_id,viewer_id)
 OR begins>clock_timestamp() OR ends<=clock_timestamp() OR begins>=ends THEN RETURN '{"error":"stale_source"}';END IF;
 IF NOT EXISTS(SELECT FROM public.profiles WHERE id=viewer_id) THEN RETURN '{"error":"not_found"}';END IF;
 IF city_lane THEN
  SELECT valid_from,jsonb_build_array(valid_until,semantic,moment,evidence,alignment,source_revision) INTO old_from,stored FROM public.roam_public_signals WHERE viewer=viewer_id AND post_id=post_key;
  IF old_from=begins AND stored=jsonb_build_array(ends,(scores->>'semantic')::float8,(scores->>'moment')::float8,(scores->>'evidence')::float8,(scores->>'alignment')::float8,rev) THEN RETURN '{"accepted":true}';END IF;
  IF old_from>=begins THEN RETURN '{"error":"stale_revision"}';END IF;
  INSERT INTO public.roam_public_signals VALUES(viewer_id,post_key,rev,begins,ends,(scores->>'semantic')::float8,(scores->>'moment')::float8,(scores->>'evidence')::float8,(scores->>'alignment')::float8)
  ON CONFLICT(viewer,post_id) DO UPDATE SET source_revision=excluded.source_revision,valid_from=excluded.valid_from,valid_until=excluded.valid_until,semantic=excluded.semantic,moment=excluded.moment,evidence=excluded.evidence,alignment=excluded.alignment;
 ELSE
  IF bind IS NOT NULL AND NOT EXISTS(SELECT FROM public.roam_occurrences o WHERE o.id=bind AND o.published AND public.roam_public_source(o.source_post,o.venue,o.host_id,viewer_id)
   AND (o.source_post=post_key OR (coalesce((o.creation_terms->>'publicMedia')::boolean,false) AND EXISTS(
    SELECT FROM public.roam_outing_media l JOIN public.post_media pm ON pm.id=l.asset AND pm.updated_at=l.asset_revision AND pm.storage_bucket=l.asset_bucket AND pm.storage_path=l.asset_path
    WHERE l.outing=o.id AND l.post=post_key AND pm.post_id=post_key AND pm.user_id=l.contributor AND pm.processing_status='ready' AND pm.moderation_status='approved' AND l.audience='public' AND public.roam_media_member(o,l.contributor,true)))))
  THEN RETURN '{"error":"stale_source"}';END IF;
  SELECT starts_at,jsonb_build_array(expires_at,outing,interest,value,affinity,destination,freshness,hide,source_revision,scope_city,new_contributor,explore_priority) INTO old_from,stored FROM public.roam_feed_facts WHERE viewer=viewer_id AND post_id=post_key;
  IF old_from=begins AND stored=jsonb_build_array(ends,bind,(scores->>'interest')::float8,(scores->>'value')::float8,(scores->>'affinity')::float8,(scores->>'destination')::float8,(scores->>'freshness')::float8,(scores->>'hide')::float8,rev,focus_city,new_author,priority) THEN RETURN '{"accepted":true}';END IF;
  IF old_from>=begins THEN RETURN '{"error":"stale_revision"}';END IF;
  INSERT INTO public.roam_feed_facts VALUES(viewer_id,post_key,rev,begins,ends,bind,(scores->>'interest')::float8,(scores->>'value')::float8,(scores->>'affinity')::float8,(scores->>'destination')::float8,(scores->>'freshness')::float8,(scores->>'hide')::float8,focus_city,new_author,priority)
  ON CONFLICT(viewer,post_id) DO UPDATE SET source_revision=excluded.source_revision,starts_at=excluded.starts_at,expires_at=excluded.expires_at,outing=excluded.outing,interest=excluded.interest,value=excluded.value,affinity=excluded.affinity,destination=excluded.destination,freshness=excluded.freshness,hide=excluded.hide,scope_city=excluded.scope_city,new_contributor=excluded.new_contributor,explore_priority=excluded.explore_priority;
 END IF; RETURN '{"accepted":true}';
END $$;
-- Apply the same exclusive grant and evidence cutoffs to reviewed search publications.
CREATE OR REPLACE FUNCTION public.roam_media_search(actor uuid,city_input text,query_input text,proposal jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE city_key text:=lower(btrim(city_input));q text:=lower(btrim(query_input));viewer_id uuid:=actor;
 slate public.roam_media_search_slates; t timestamptz:=statement_timestamp();begins timestamptz;ends timestamptz;grant_until timestamptz;
BEGIN
 IF proposal IS NOT NULL THEN
  viewer_id:=(proposal->>'viewer')::uuid;begins:=(proposal->>'startsAt')::timestamptz;ends:=(proposal->>'expiresAt')::timestamptz;
  PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(viewer_id,city_key,q)::text,4069));
  PERFORM 1 FROM public.roam_media_search_slates WHERE viewer=viewer_id AND city=city_key AND query_key=q FOR UPDATE;
  SELECT expires_at INTO grant_until FROM public.roam_signal_publishers WHERE city=city_key AND principal=actor FOR SHARE;
  t:=clock_timestamp();
  IF NOT FOUND OR grant_until<=t THEN RETURN '{"error":"forbidden"}';END IF;
  IF begins>t OR ends<=t OR ends<=begins OR NOT EXISTS(SELECT FROM public.profiles WHERE id=viewer_id)
    OR (SELECT count(DISTINCT c->>'asset') FROM public.roam_visible_search_cards(viewer_id,city_key,proposal->'cards') c)<>jsonb_array_length(proposal->'cards')
  THEN RETURN '{"error":"stale_source"}';END IF;
  INSERT INTO public.roam_media_search_slates AS s VALUES(viewer_id,city_key,q,actor,begins,ends,proposal)
  ON CONFLICT(viewer,city,query_key) DO UPDATE SET terms=excluded.terms,publisher=excluded.publisher,starts_at=excluded.starts_at,expires_at=excluded.expires_at
  WHERE s.starts_at<excluded.starts_at OR (s.publisher=actor AND s.starts_at=excluded.starts_at AND s.terms=excluded.terms);
  IF NOT FOUND THEN RETURN '{"error":"stale_revision"}';END IF;
  RETURN '{"accepted":true}';
 END IF;
 SELECT s.* INTO slate FROM public.roam_media_search_slates s JOIN public.roam_signal_publishers a ON a.city=s.city AND a.principal=s.publisher AND a.expires_at>t
 WHERE s.viewer=viewer_id AND s.city=city_key AND s.query_key=q AND s.starts_at<=t AND s.expires_at>t;
 IF NOT FOUND THEN RETURN '{"cards":[]}';END IF;
 RETURN jsonb_build_object('contract',slate.terms->'contract','cards',(SELECT coalesce(jsonb_agg(c),'[]') FROM public.roam_visible_search_cards(viewer_id,city_key,slate.terms->'cards') c));
END $$;
COMMIT;
