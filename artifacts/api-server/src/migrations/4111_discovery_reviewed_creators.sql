BEGIN;
-- The review certifies the native object's creator ID for exactly this source revision.
ALTER TABLE public.event_menu_source_terms ADD COLUMN reviewed_creator uuid, ADD COLUMN creator_review_revision bigint;
CREATE FUNCTION public.reset_event_creator_review() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 NEW.reviewed_creator:=NULL;
 NEW.creator_review_revision:=NULL;
 RETURN NEW;
END; $$;
CREATE TRIGGER reset_event_creator_review BEFORE UPDATE OF revision ON public.event_menu_source_terms
 FOR EACH ROW WHEN (OLD.revision IS DISTINCT FROM NEW.revision) EXECUTE FUNCTION public.reset_event_creator_review();
CREATE FUNCTION public.publish_menu_creator_review(p_actor uuid,p_kind text,p_object uuid,p_command uuid,p jsonb)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE result text; creator uuid:=(p->>'reviewed_creator')::uuid; owner_id uuid;
BEGIN
 IF creator IS NULL OR p_kind NOT IN ('event','roam','trail') THEN RETURN 'invalid'; END IF;
 IF p_kind='event' THEN
  result:=public.publish_event_menu('source',p_actor,NULL,p_command,p||jsonb_build_object('event',p_object));
 ELSE
  result:=public.publish_discovery_menu_visit(p_actor,p_kind,p_object,p_command,p||jsonb_build_object('creator_object',p_object,'creator_kind',p_kind));
 END IF;
 IF result IS DISTINCT FROM 'published' THEN RETURN result; END IF;
 IF p_kind='event' THEN SELECT host_id INTO owner_id FROM public.events WHERE id=p_object FOR SHARE;
 ELSIF p_kind='trail' THEN SELECT created_by INTO owner_id FROM public.trails WHERE id=p_object;
 ELSE SELECT r.host_id INTO owner_id FROM public.discovery_roam_visit(p_object,p_actor,floor(extract(epoch FROM statement_timestamp()))::bigint) r;
 END IF;
 -- Roll the source write and its idempotency receipt back together on a mismatch.
 IF owner_id IS DISTINCT FROM creator THEN RAISE EXCEPTION USING ERRCODE='P4111'; END IF;
 IF p_kind='event' THEN
  UPDATE public.event_menu_source_terms SET reviewed_creator=creator,creator_review_revision=revision WHERE event_id=p_object;
 END IF;
 RETURN result;
EXCEPTION WHEN SQLSTATE 'P4111' THEN RETURN 'conflict';
END; $$;
REVOKE ALL ON FUNCTION public.publish_menu_creator_review(uuid,text,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.publish_menu_creator_review(uuid,text,uuid,uuid,jsonb) TO service_role;

ALTER FUNCTION public.read_discovery_menu_shadow(uuid,uuid,text,uuid,text,bigint,integer,integer) RENAME TO read_discovery_menu_catalog;
CREATE FUNCTION public.read_discovery_menu_shadow(p_viewer uuid,p_device uuid,p_surface text,p_trip uuid,p_city text,p_now bigint,
 p_channel_limit integer DEFAULT 128,p_pool_limit integer DEFAULT 256) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH snapshot AS MATERIALIZED (
  SELECT public.read_discovery_menu_catalog(p_viewer,p_device,p_surface,p_trip,p_city,p_now,p_channel_limit,p_pool_limit) j
 ), candidates AS (
  SELECT j->'guards'->(c->>'candidate_id') AS guard,c,(c->>'candidate_id')::uuid AS id,(c->>'creator_id')::uuid AS creator
  FROM snapshot CROSS JOIN LATERAL jsonb_array_elements(j->'candidates') c WHERE c->>'creator_id' IS NOT NULL
 ), verified AS (
  SELECT c.id,c.creator,c.guard FROM candidates c JOIN public.event_menu_source_terms s ON s.event_id=c.id
   AND s.reviewed_creator=c.creator AND s.creator_review_revision=s.revision
   AND c.guard->0=jsonb_build_array(s.event_updated_at,s.revision,s.receipt)
  UNION ALL
  SELECT c.id,c.creator,c.guard FROM candidates c JOIN public.discovery_menu_visits v ON v.object_id=c.id
   AND v.kind=CASE c.c->>'kind' WHEN 'outing' THEN 'roam' WHEN 'trail' THEN 'trail' END
   AND v.terms->>'creator_object'=c.id::text AND v.terms->>'creator_kind'=v.kind AND v.terms->>'reviewed_creator'=c.creator::text AND c.guard->0=jsonb_build_array(v.object_version,v.place_version,
     v.revision,v.terms->>'receipt',(v.terms->>'checkpoint')::integer)
 )
 SELECT j||jsonb_build_object('reviewed_creators',coalesce((SELECT jsonb_object_agg(id,creator) FROM verified),'{}'),
  'guards',(j->'guards')||coalesce((SELECT jsonb_object_agg(id,guard||jsonb_build_array(creator)) FROM verified),'{}'))
 FROM snapshot WHERE j IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.read_discovery_menu_shadow(uuid,uuid,text,uuid,text,bigint,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.read_discovery_menu_shadow(uuid,uuid,text,uuid,text,bigint,integer,integer) TO service_role;
COMMIT;
