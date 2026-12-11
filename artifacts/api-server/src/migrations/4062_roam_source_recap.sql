BEGIN;
CREATE FUNCTION public.roam_owned_sources(actor uuid,selected uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('sources',coalesce(jsonb_agg(to_jsonb(r) ORDER BY created DESC,id),'[]')) FROM (
 SELECT p.id,p.canonical_place_id venue,v.name AS place,v.city,left(p.content,100) AS title,p.created_at created,
 coalesce((SELECT jsonb_agg(jsonb_build_object('id',pm.id,'kind',pm.media_type) ORDER BY pm.sort_order,pm.id) FROM public.post_media pm
 WHERE pm.post_id=p.id AND pm.user_id=actor AND pm.processing_status='ready' AND pm.moderation_status='approved'),'[]') assets
 FROM public.posts p JOIN public.places v ON v.id=p.canonical_place_id WHERE p.author_id=actor AND (selected IS NULL OR p.id=selected)
 AND public.roam_public_source(p.id,v.id,actor,actor) ORDER BY p.created_at DESC,p.id LIMIT 50) r
$$;
CREATE TABLE public.roam_outing_media(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),outing uuid NOT NULL REFERENCES public.roam_occurrences ON DELETE CASCADE,
 contributor uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,intent uuid NOT NULL,asset uuid NOT NULL,asset_revision timestamptz NOT NULL,asset_bucket text NOT NULL,asset_path text NOT NULL,
 post uuid NOT NULL,audience text NOT NULL CHECK(audience IN ('group','public')),received_at timestamptz NOT NULL,UNIQUE(outing,contributor,intent));
CREATE INDEX roam_media_outing_time ON public.roam_outing_media(outing,received_at);
ALTER TABLE public.roam_outing_media ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_outing_media FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.roam_media_member(o public.roam_occurrences,actor uuid,checked_only boolean) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT public.roam_can_view(o,actor) AND (o.host_id=actor OR actor=ANY(o.cohosts) OR EXISTS(SELECT FROM public.roam_parties p WHERE p.outing_id=o.id AND p.booker_id=actor AND (p.state='checked_in' OR (NOT checked_only AND p.state='approved'))))
$$;
CREATE FUNCTION public.roam_media_action(actor uuid,outing_id uuid,op text,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE o public.roam_occurrences;link public.roam_outing_media;pm public.post_media;source public.posts;items jsonb;t timestamptz;
BEGIN
 SELECT * INTO o FROM public.roam_occurrences WHERE id=outing_id FOR UPDATE;
 IF NOT FOUND OR NOT public.roam_can_view(o,actor) OR (o.moment_id IS NULL AND NOT public.roam_public_source(o.source_post,o.venue,o.host_id,actor)) THEN RETURN '{"error":"not_found"}';END IF;
 t:=clock_timestamp();
 IF op='attach' THEN
  IF NOT public.roam_media_member(o,actor,true) THEN RETURN '{"error":"forbidden"}'; END IF;
  SELECT * INTO link FROM public.roam_outing_media l WHERE l.outing=o.id AND l.contributor=actor AND l.intent=(terms->>'intent')::uuid;
  IF FOUND THEN
   IF link.asset<>(terms->>'asset')::uuid OR link.audience<>terms->>'audience' THEN RETURN '{"error":"key_conflict"}'; END IF;
   RETURN jsonb_build_object('outcome','acknowledged','id',link.id);
  END IF;
  IF NOT o.active OR NOT o.started OR t<o.starts_at OR t>=o.ends_at THEN RETURN '{"error":"outside_live_window"}'; END IF;
  IF terms->>'audience'='public' AND NOT(o.published AND coalesce((o.creation_terms->>'publicMedia')::boolean,false)) THEN RETURN '{"error":"forbidden"}';END IF;
  SELECT * INTO pm FROM public.post_media WHERE id=(terms->>'asset')::uuid AND user_id=actor AND processing_status='ready' AND moderation_status='approved' FOR SHARE;
  IF NOT FOUND THEN RETURN '{"error":"not_found"}';END IF;
  SELECT * INTO source FROM public.posts WHERE id=pm.post_id FOR SHARE;
  IF NOT FOUND OR NOT public.roam_public_source(source.id,source.canonical_place_id,actor,actor) THEN RETURN '{"error":"not_found"}';END IF;
  INSERT INTO public.roam_outing_media(outing,contributor,intent,asset,asset_revision,asset_bucket,asset_path,post,audience,received_at)
   VALUES(o.id,actor,(terms->>'intent')::uuid,pm.id,pm.updated_at,pm.storage_bucket,pm.storage_path,pm.post_id,terms->>'audience',t) RETURNING * INTO link;
  RETURN jsonb_build_object('outcome','attached','id',link.id);
 ELSIF op='read' THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'post',p.id,'asset',media.id,'kind',media.media_type,'receivedAt',l.received_at,'audience',l.audience) ORDER BY l.received_at,l.id),'[]') INTO items
  FROM public.roam_outing_media l JOIN public.post_media media ON media.id=l.asset AND media.post_id=l.post AND media.updated_at=l.asset_revision AND media.storage_bucket=l.asset_bucket AND media.storage_path=l.asset_path AND media.user_id=l.contributor
  JOIN public.posts p ON p.id=l.post WHERE l.outing=o.id AND media.processing_status='ready' AND media.moderation_status='approved'
  AND public.roam_media_member(o,l.contributor,true) AND public.roam_public_source(p.id,p.canonical_place_id,l.contributor,actor)
  AND ((l.audience='public' AND o.published AND coalesce((o.creation_terms->>'publicMedia')::boolean,false)) OR public.roam_media_member(o,actor,false));
  RETURN jsonb_build_object('items',items,'canAttach',o.active AND o.started AND o.starts_at<=t AND t<o.ends_at AND public.roam_media_member(o,actor,true),'publicAllowed',o.published AND coalesce((o.creation_terms->>'publicMedia')::boolean,false));
 END IF;RETURN '{"error":"invalid_action"}';
END $$;
REVOKE ALL ON FUNCTION public.roam_owned_sources(uuid,uuid),public.roam_media_member(public.roam_occurrences,uuid,boolean),public.roam_media_action(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.roam_owned_sources(uuid,uuid),public.roam_media_action(uuid,uuid,text,jsonb) TO service_role;
-- A currently permitted public contribution can supply evidence when the root has no current scores.
CREATE OR REPLACE FUNCTION public.roam_city_source(o public.roam_occurrences,actor uuid,t timestamptz)
RETURNS SETOF public.roam_public_signals LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT sig.* FROM (
  SELECT o.source_post AS post,true AS root, NULL::timestamptz AS released
  UNION ALL
  SELECT p.id,false,coalesce(p.publish_at,p.created_at) FROM public.roam_outing_media l
  JOIN public.posts p ON p.id=l.post JOIN public.post_media pm ON pm.id=l.asset AND pm.post_id=l.post AND pm.user_id=l.contributor
  AND pm.updated_at=l.asset_revision AND pm.storage_bucket=l.asset_bucket AND pm.storage_path=l.asset_path
  WHERE l.outing=o.id AND l.audience='public' AND o.published AND coalesce((o.creation_terms->>'publicMedia')::boolean,false)
  AND pm.processing_status='ready' AND pm.moderation_status='approved' AND public.roam_media_member(o,l.contributor,true)
  AND public.roam_public_source(p.id,p.canonical_place_id,l.contributor,actor)
  AND NOT EXISTS(SELECT FROM public.user_mutes mu WHERE mu.muter_id=actor AND mu.muted_id=l.contributor AND mu.mute_types && ARRAY['all','posts'])
 ) permitted JOIN public.posts src ON src.id=permitted.post
 JOIN public.roam_public_signals sig ON sig.viewer=actor AND sig.post_id=src.id AND sig.source_revision=src.updated_at AND t>=sig.valid_from AND t<sig.valid_until
 ORDER BY permitted.root DESC,permitted.released DESC,src.id LIMIT 1
$$;
CREATE FUNCTION public.roam_current_feed_facts(actor uuid,ids uuid[]) RETURNS TABLE(key uuid,author uuid,topic text,outing uuid,parent_id uuid,released_at timestamptz,scope_city text,new_contributor boolean,explore_priority float8,signals jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT p.id,p.author_id,p.category::text,f.outing,o.source_post,coalesce(p.publish_at,p.created_at),f.scope_city,f.new_contributor,f.explore_priority,jsonb_build_object('interest',f.interest,'value',f.value,'affinity',f.affinity,'destination',f.destination,'freshness',f.freshness,'hide',f.hide)
 FROM public.roam_feed_facts f JOIN public.posts p ON p.id=f.post_id LEFT JOIN public.roam_occurrences o ON o.id=f.outing
 WHERE f.viewer=actor AND p.id=ANY(ids) AND statement_timestamp()>=f.starts_at AND statement_timestamp()<f.expires_at AND p.updated_at=f.source_revision
 AND p.visibility='public' AND p.post_reference_id IS NULL AND p.status='active' AND p.deleted_at IS NULL AND p.tombstoned_at IS NULL
 AND (f.outing IS NULL OR (o.published AND public.roam_public_source(o.source_post,o.venue,o.host_id,actor) AND (o.source_post=p.id OR
 (coalesce((o.creation_terms->>'publicMedia')::boolean,false) AND EXISTS (
  SELECT FROM public.roam_outing_media l JOIN public.post_media pm ON pm.id=l.asset AND pm.post_id=l.post AND pm.updated_at=l.asset_revision
  AND pm.storage_bucket=l.asset_bucket AND pm.storage_path=l.asset_path AND pm.user_id=l.contributor
  WHERE l.outing=o.id AND l.post=p.id AND l.audience='public' AND pm.processing_status='ready' AND pm.moderation_status='approved'
  AND public.roam_media_member(o,l.contributor,true) AND public.roam_public_source(p.id,p.canonical_place_id,l.contributor,actor))))))
$$;
REVOKE ALL ON FUNCTION public.roam_current_feed_facts(uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_current_feed_facts(uuid,uuid[]) TO service_role;
CREATE FUNCTION public.roam_source_recaps(actor uuid,source uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('outings',coalesce(jsonb_agg(to_jsonb(s) ORDER BY "startsAt" DESC,id),'[]')) FROM (
 SELECT o.id,o.activity,o.starts_at AS "startsAt",o.ends_at AS "endsAt"
 FROM public.roam_occurrences o WHERE o.source_post=source AND o.published AND o.started
 AND public.roam_public_source(o.source_post,o.venue,o.host_id,actor) ORDER BY o.starts_at DESC,o.id LIMIT 50) s;
$$;
REVOKE ALL ON FUNCTION public.roam_source_recaps(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_source_recaps(uuid,uuid) TO service_role;
COMMIT;
