BEGIN;

CREATE OR REPLACE FUNCTION public.roam_media_parents(viewer uuid,ids uuid[],country text,age_years integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH RECURSIVE chain(root,id,ref,author,seen,ok) AS (
  SELECT p.id,p.id,p.post_reference_id,p.author_id,ARRAY[p.id],true FROM public.posts p WHERE p.id=ANY(ids)
  UNION ALL
  SELECT c.root,p.id,p.post_reference_id,p.author_id,c.seen||p.id,
   p.id IS NOT NULL AND NOT p.id=ANY(c.seen) AND p.status='active' AND p.post_status='published'
   AND p.deleted_at IS NULL AND p.tombstoned_at IS NULL AND coalesce(p.publish_at,'-infinity')<=statement_timestamp()
   AND coalesce(p.published_at,'-infinity')<=statement_timestamp()
   AND (p.author_id=viewer OR (p.visibility='public' AND NOT p.sharing_disabled AND NOT p.reposting_disabled))
   AND h.account_status='active' AND (p.author_id=viewer OR NOT h.is_private OR EXISTS(SELECT FROM public.user_follows WHERE follower_id=viewer AND following_id=h.id))
   AND NOT authz.is_blocked(p.author_id,viewer) AND NOT EXISTS(SELECT FROM public.user_mutes WHERE muter_id=viewer AND muted_id=h.id)
   AND NOT EXISTS(SELECT FROM public.post_hides WHERE user_id=viewer AND post_id=p.id)
   AND NOT EXISTS(SELECT FROM public.user_account_states WHERE user_id=h.id AND state IN('suspended','banned') AND (expires_at IS NULL OR expires_at>statement_timestamp()))
   AND (p.geo_restriction IS NULL OR upper(country)=ANY(regexp_split_to_array(upper(p.geo_restriction),'\s*,\s*')))
   AND (NOT coalesce(p.age_restriction_enabled,false) OR age_years BETWEEN coalesce(p.age_min,0) AND coalesce(p.age_max,2147483647))
   AND NOT EXISTS(SELECT FROM public.post_media WHERE post_id=p.id AND (processing_status<>'ready' OR moderation_status IS DISTINCT FROM 'approved'))
  FROM chain c LEFT JOIN public.post_destination_references r ON r.id=c.ref AND r.profile_post_id=c.id AND r.owner_id=c.author
  LEFT JOIN public.posts p ON p.id=r.post_id LEFT JOIN public.profiles h ON h.id=p.author_id WHERE c.ok AND c.ref IS NOT NULL
 )
 SELECT coalesce(jsonb_agg(root),'[]') FROM chain WHERE ok AND ref IS NULL
$$;

CREATE OR REPLACE FUNCTION public.roam_public_source(post_key uuid,place_key uuid,host_key uuid,viewer uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.posts s JOIN public.profiles h ON h.id=s.author_id
 JOIN public.places v ON v.id=place_key
 WHERE EXISTS (SELECT FROM public.feature_flags WHERE flag='roam_public_live_plans_enabled' AND enabled)
 AND s.location_privacy_mode='none'
 AND NOT EXISTS(SELECT FROM public.hidden_gems g WHERE g.canonical_place_id=place_key::text AND g.sensitivity_level IS DISTINCT FROM 'public')
 AND NOT EXISTS(SELECT FROM public.post_media pm WHERE pm.post_id=s.id AND pm.moderation_status IS DISTINCT FROM 'approved')
 AND s.id=post_key AND s.author_id=host_key AND s.canonical_place_id=place_key
 AND s.trip_id IS NULL AND s.post_reference_id IS NULL AND s.status='active' AND s.post_status='published'
 AND s.visibility='public' AND s.deleted_at IS NULL AND s.tombstoned_at IS NULL
 AND coalesce(s.published_at,'-infinity')<=statement_timestamp()
 AND (s.publish_at IS NULL OR s.publish_at<=statement_timestamp()) AND NOT coalesce(s.sharing_disabled,true)
 AND s.geo_restriction IS NULL AND NOT coalesce(s.age_restriction_enabled,false)
 AND NOT coalesce(h.is_private,true) AND h.account_status='active'
 AND NOT EXISTS(SELECT FROM public.user_account_states WHERE user_id IN (host_key,viewer)
 AND state IN ('suspended','banned') AND (expires_at IS NULL OR expires_at>statement_timestamp()))
 AND NOT authz.is_blocked(host_key,viewer) AND v.status='active' AND v.merged_into_place_id IS NULL
 AND nullif(btrim(v.city),'') IS NOT NULL AND public.canonical_place_is_visible(v.id))
$$;

-- A public circle becomes a Roam publisher only when its current owner opts in.
-- Subscriptions and post links confer no circle membership or post audience.
CREATE TABLE public.roam_community_publishers (
  circle_id uuid PRIMARY KEY REFERENCES public.circles ON DELETE CASCADE
);
CREATE TABLE public.roam_community_follows (
  viewer uuid REFERENCES public.profiles ON DELETE CASCADE,
  community uuid REFERENCES public.roam_community_publishers ON DELETE CASCADE,
  PRIMARY KEY(viewer,community)
);
CREATE TABLE public.roam_community_posts (
  post_id uuid REFERENCES public.posts ON DELETE CASCADE,
  community uuid REFERENCES public.roam_community_publishers ON DELETE CASCADE,
  PRIMARY KEY(post_id,community)
);
CREATE INDEX roam_community_subscribers ON public.roam_community_follows(community);
CREATE INDEX roam_published_community_posts ON public.roam_community_posts(community);
ALTER TABLE public.roam_community_publishers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roam_community_follows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roam_community_posts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_community_publishers,public.roam_community_follows,public.roam_community_posts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.roam_end_community_publication() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id OR NEW.visibility IS DISTINCT FROM 'public' THEN
    DELETE FROM public.roam_community_publishers WHERE circle_id=OLD.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER roam_end_community_publication AFTER UPDATE OF owner_id,visibility ON public.circles
  FOR EACH ROW EXECUTE FUNCTION public.roam_end_community_publication();
REVOKE ALL ON FUNCTION public.roam_end_community_publication() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.roam_public_publisher(actor uuid, publisher uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.profiles h WHERE h.id=publisher AND NOT h.is_private AND h.account_status='active'
   AND NOT authz.is_blocked(actor,publisher)
   AND NOT EXISTS(SELECT FROM public.user_mutes m WHERE m.muter_id=actor AND m.muted_id=publisher)
   AND NOT EXISTS(SELECT FROM public.user_account_states u WHERE u.user_id IN(actor,publisher) AND u.state IN('suspended','banned')
     AND (u.expires_at IS NULL OR u.expires_at>statement_timestamp())))
$$;
REVOKE ALL ON FUNCTION public.roam_public_publisher(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_public_publisher(uuid,uuid) TO service_role;

CREATE FUNCTION public.roam_follows_publication(actor uuid,post_key uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.roam_community_follows f JOIN public.roam_community_posts cp USING(community)
   JOIN public.circles c ON c.id=f.community JOIN public.posts p ON p.id=cp.post_id
   WHERE f.viewer=actor AND cp.post_id=post_key AND p.author_id=c.owner_id AND c.visibility='public'
   AND p.visibility='public' AND public.roam_public_publisher(actor,c.owner_id))
$$;
REVOKE ALL ON FUNCTION public.roam_follows_publication(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_follows_publication(uuid,uuid) TO service_role;

CREATE FUNCTION public.roam_communities(actor uuid, op text, target uuid, source_post uuid, country text DEFAULT NULL, age_years integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE owned_circle public.circles;
BEGIN
 IF op='list' THEN
   RETURN (SELECT jsonb_build_object('communities',coalesce(jsonb_agg(to_jsonb(page) ORDER BY id),'[]')) FROM (
     SELECT c.id,c.name,c.owner_id=actor AS owned,p.circle_id IS NOT NULL AS published,
       EXISTS(SELECT FROM public.roam_community_follows f WHERE f.community=c.id AND f.viewer=actor) AS following
     FROM public.circles c
     LEFT JOIN public.roam_community_publishers p ON p.circle_id=c.id
     WHERE (target IS NULL OR c.id>target) AND c.visibility='public' AND public.roam_public_publisher(actor,c.owner_id)
       AND (c.owner_id=actor OR p.circle_id IS NOT NULL)
     ORDER BY c.id LIMIT 50) page);
 END IF;
 SELECT * INTO owned_circle FROM public.circles WHERE id=target FOR UPDATE;
 IF op='unfollow' THEN DELETE FROM public.roam_community_follows WHERE viewer=actor AND community=target; RETURN '{"following":false}'; END IF;
 IF NOT FOUND OR owned_circle.visibility<>'public' OR NOT public.roam_public_publisher(actor,owned_circle.owner_id) THEN RETURN '{"error":"not_found"}'; END IF;
 IF op='follow' THEN
   IF NOT EXISTS(SELECT FROM public.roam_community_publishers WHERE circle_id=target) THEN RETURN '{"error":"not_found"}'; END IF;
   INSERT INTO public.roam_community_follows VALUES(actor,target) ON CONFLICT DO NOTHING;
   RETURN '{"following":true}';
 END IF;
 IF owned_circle.owner_id<>actor THEN RETURN '{"error":"forbidden"}'; END IF;
 IF op='sources' THEN
   RETURN (SELECT jsonb_build_object('sources',coalesce(jsonb_agg(to_jsonb(page) ORDER BY id),'[]')) FROM (
     SELECT p.id,left(p.content,100) AS title, EXISTS(SELECT FROM public.roam_community_posts cp WHERE cp.community=target AND cp.post_id=p.id) AS attached
     FROM public.posts p WHERE p.author_id=actor AND p.status='active' AND p.post_status='published' AND p.visibility='public'
       AND (source_post IS NULL OR p.id>source_post) AND p.deleted_at IS NULL AND p.tombstoned_at IS NULL
       AND coalesce(p.publish_at,'-infinity')<=statement_timestamp() AND coalesce(p.published_at,'-infinity')<=statement_timestamp()
       AND (p.post_reference_id IS NULL OR public.roam_media_parents(actor,ARRAY[p.id],$5,$6) ? p.id::text)
       AND NOT EXISTS(SELECT FROM public.post_media pm WHERE pm.post_id=p.id AND (pm.processing_status<>'ready' OR pm.moderation_status IS DISTINCT FROM 'approved'))
     ORDER BY p.id LIMIT 50) page);
 END IF;
 IF op='enable' THEN INSERT INTO public.roam_community_publishers VALUES(target) ON CONFLICT DO NOTHING;
 ELSIF op='disable' THEN DELETE FROM public.roam_community_publishers WHERE circle_id=target;
 ELSIF op='remove' THEN DELETE FROM public.roam_community_posts WHERE post_id=source_post AND community=target;
 ELSIF op='attach' THEN
   IF NOT EXISTS(SELECT FROM public.roam_community_publishers WHERE circle_id=target)
    OR NOT EXISTS(SELECT FROM public.posts p WHERE p.id=source_post AND p.author_id=actor AND p.status='active'
      AND p.post_status='published' AND p.visibility='public' AND p.deleted_at IS NULL AND p.tombstoned_at IS NULL
      AND coalesce(p.publish_at,'-infinity')<=statement_timestamp() AND coalesce(p.published_at,'-infinity')<=statement_timestamp()
       AND (p.post_reference_id IS NULL OR public.roam_media_parents(actor,ARRAY[p.id],$5,$6) ? p.id::text)
       AND NOT EXISTS(SELECT FROM public.post_media pm WHERE pm.post_id=p.id AND (pm.processing_status<>'ready' OR pm.moderation_status IS DISTINCT FROM 'approved')) FOR SHARE) THEN RETURN '{"error":"not_found"}'; END IF;
   INSERT INTO public.roam_community_posts VALUES(source_post,target) ON CONFLICT DO NOTHING;
 ELSE RETURN '{"error":"not_found"}'; END IF;
 RETURN '{"ok":true}';
END $$;
REVOKE ALL ON FUNCTION public.roam_communities(uuid,text,uuid,uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_communities(uuid,text,uuid,uuid,text,integer) TO service_role;

-- Capture IDs in one database snapshot. Membership and save predicates stay
-- beside their owners and never travel in the PostgREST URL.
CREATE FUNCTION public.roam_discovery_ids(actor uuid, facet text, video_only boolean,
  latitude float8, longitude float8, wanted uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(p.id ORDER BY
    CASE WHEN p.location_privacy_mode='delayed_until_exit' AND p.author_id<>actor
         THEN p.created_at ELSE coalesce(p.published_at,p.publish_at,p.created_at) END DESC,
    p.id ASC), '[]'::jsonb)
  FROM public.posts p
  WHERE p.status='active' AND p.post_status='published'
    AND p.deleted_at IS NULL AND p.tombstoned_at IS NULL
    AND coalesce(p.publish_at,'-infinity') <= statement_timestamp() AND coalesce(p.published_at,'-infinity')<=statement_timestamp()
    AND (wanted IS NULL OR p.id=ANY(wanted))
    AND (NOT video_only OR p.has_video)
    AND CASE facet
      WHEN 'following' THEN EXISTS (SELECT FROM public.user_follows f WHERE f.follower_id=actor AND f.following_id=p.author_id) OR public.roam_follows_publication(actor,p.id)
      WHEN 'saved' THEN p.visibility='public' AND EXISTS (SELECT FROM public.post_saves s WHERE s.user_id=actor AND s.post_id=p.id)
      WHEN 'all' THEN p.visibility='public'
      WHEN 'photos' THEN p.visibility='public' AND NOT p.has_video
      WHEN 'videos' THEN p.visibility='public' AND p.has_video
      WHEN 'nearby' THEN p.visibility='public' AND EXISTS (
        SELECT FROM public.places place WHERE place.id=p.canonical_place_id
          AND $4 IS NOT NULL AND $5 IS NOT NULL
          AND public.st_dwithin(place.geog,public.st_setsrid(public.st_makepoint($5,$4),4326)::public.geography,50000))
      ELSE false END
$$;
REVOKE ALL ON FUNCTION public.roam_discovery_ids(uuid,text,boolean,float8,float8,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_discovery_ids(uuid,text,boolean,float8,float8,uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.roam_watch_slate(actor uuid,context jsonb,identity uuid,candidates uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE s public.roam_watch_slates; t timestamptz:=statement_timestamp();
BEGIN
 IF identity IS NULL THEN
  IF candidates IS NULL THEN RETURN NULL;END IF;
  DELETE FROM public.roam_watch_slates WHERE id IN (SELECT id FROM public.roam_watch_slates WHERE expires_at<=t ORDER BY expires_at LIMIT 128 FOR UPDATE SKIP LOCKED);
  INSERT INTO public.roam_watch_slates(viewer,scope,ids) VALUES(actor,context,candidates) RETURNING * INTO s;
 ELSE
  SELECT * INTO s FROM public.roam_watch_slates WHERE id=identity AND viewer=actor AND scope=context AND expires_at>t;
  IF NOT FOUND THEN RETURN NULL;END IF;
 END IF;
 RETURN jsonb_build_object('id',s.id,'ids',s.ids,'key',s.signing_key);
END $$;
REVOKE ALL ON FUNCTION public.roam_watch_slate(uuid,jsonb,uuid,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.roam_watch_slate(uuid,jsonb,uuid,uuid[]) TO service_role;

-- Scope candidates before projection. The API checks the disclosed city/place
-- again after applying the viewer's location ceiling.
CREATE FUNCTION public.roam_world_ids(actor uuid, following boolean, author_key uuid,
  place_key uuid, trip_key uuid, city_hint text, category_hint text, authors uuid[] DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(p.id ORDER BY p.created_at DESC,p.id),'[]'::jsonb)
  FROM public.posts p WHERE p.status='active'
    AND (author_key IS NULL OR p.author_id=author_key)
    AND (authors IS NULL OR p.author_id=ANY(authors))
    AND (place_key IS NULL OR p.canonical_place_id=place_key)
    AND (trip_key IS NULL OR p.trip_id=trip_key)
    AND (category_hint IS NULL OR p.category=category_hint)
    AND (city_hint IS NULL OR lower(btrim(p.location_city))=lower(btrim(city_hint)))
    AND CASE WHEN author_key=actor THEN true WHEN following THEN EXISTS (
      SELECT FROM public.user_follows f WHERE f.follower_id=actor AND f.following_id=p.author_id
    ) OR public.roam_follows_publication(actor,p.id) ELSE p.visibility='public' END
$$;
REVOKE ALL ON FUNCTION public.roam_world_ids(uuid,boolean,uuid,uuid,uuid,text,text,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_world_ids(uuid,boolean,uuid,uuid,uuid,text,text,uuid[]) TO service_role;

-- Owner library includes independent drafts and archived media. A derivative still needs
-- its source, even when the viewer owns the copy.
CREATE FUNCTION public.roam_tagged_ids(actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(source_id ORDER BY latest DESC, source_id),'[]'::jsonb)
  FROM (SELECT source_id,max(created_at) AS latest FROM public.tags t WHERE tagged_user_id=actor
    AND NOT authz.is_blocked(actor,t.tagger_id)
    AND NOT EXISTS(SELECT FROM public.user_mutes m WHERE m.muter_id=actor AND m.muted_id=t.tagger_id)
    AND source_type='post' AND status='approved' AND NOT suppressed
    AND source_id ~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
    GROUP BY source_id) t
$$;
REVOKE ALL ON FUNCTION public.roam_tagged_ids(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_tagged_ids(uuid) TO service_role;

CREATE FUNCTION public.roam_viewer_trips(actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT coalesce(jsonb_agg(t.id),'[]'::jsonb) FROM (
   SELECT id FROM public.trips WHERE owner_id=actor UNION
   SELECT trip_id FROM public.trip_members WHERE user_id=actor AND status='accepted' AND role IN('owner','co_host','member','viewer')
 ) t
$$;
REVOKE ALL ON FUNCTION public.roam_viewer_trips(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_viewer_trips(uuid) TO service_role;

CREATE FUNCTION public.roam_people_peers(actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object(
   'trips', (SELECT coalesce(jsonb_agg(DISTINCT p.user_id),'[]') FROM public.trip_members a JOIN public.trip_members p USING(trip_id)
     WHERE a.user_id=actor AND p.user_id<>actor AND a.status='accepted' AND p.status='accepted'),
   'moments', (SELECT coalesce(jsonb_agg(DISTINCT p.user_id),'[]') FROM public.shared_moment_memberships a
     JOIN public.shared_moment_memberships p USING(moment_id) WHERE a.user_id=actor AND p.user_id<>actor AND a.status='accepted' AND p.status='accepted'))
$$;
REVOKE ALL ON FUNCTION public.roam_people_peers(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_people_peers(uuid) TO service_role;

CREATE FUNCTION public.roam_library_ids(actor uuid, country text, age_years integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(p.id ORDER BY p.created_at DESC,p.id),'[]'::jsonb)
  FROM public.posts p WHERE p.author_id=actor AND p.deleted_at IS NULL AND p.tombstoned_at IS NULL
    AND p.status::text IN ('active','archived')
    AND (p.post_reference_id IS NULL OR public.roam_media_parents(actor,ARRAY[p.id],country,age_years) ? p.id::text)
$$;
REVOKE ALL ON FUNCTION public.roam_library_ids(uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_library_ids(uuid,text,integer) TO service_role;

CREATE FUNCTION public.roam_home_ids(actor uuid,wanted uuid[],country text,age_years integer,ranked boolean DEFAULT false,include_public boolean DEFAULT false) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
  WITH sources AS (
    SELECT p.id,p.author_id,(p.visibility='public' AND include_public) AS discovery,CASE WHEN p.location_privacy_mode='delayed_until_exit' AND p.author_id<>actor
        THEN p.created_at ELSE coalesce(p.published_at,p.publish_at,p.created_at) END AS released
    FROM public.posts p JOIN public.profiles h ON h.id=p.author_id
    WHERE (wanted IS NULL OR p.id=ANY(wanted)) AND p.status='active' AND p.post_status='published'
      AND p.deleted_at IS NULL AND p.tombstoned_at IS NULL AND coalesce(p.publish_at,'-infinity')<=statement_timestamp() AND coalesce(p.published_at,'-infinity')<=statement_timestamp()
      AND h.account_status='active' AND NOT authz.is_blocked(actor,p.author_id)
      AND (NOT h.is_private OR p.author_id=actor OR EXISTS(SELECT FROM public.user_follows f WHERE f.follower_id=actor AND f.following_id=p.author_id))
      AND NOT EXISTS(SELECT FROM public.post_media pm WHERE pm.post_id=p.id AND (pm.processing_status<>'ready' OR pm.moderation_status IS DISTINCT FROM 'approved'))
      AND (p.post_reference_id IS NULL OR public.roam_media_parents(actor,ARRAY[p.id],$3,$4) ? p.id::text)
      AND (p.geo_restriction IS NULL OR upper($3)=ANY(regexp_split_to_array(upper(p.geo_restriction),'\s*,\s*')))
      AND (NOT coalesce(p.age_restriction_enabled,false) OR age_years BETWEEN coalesce(p.age_min,0) AND coalesce(p.age_max,2147483647))
      AND NOT EXISTS(SELECT FROM public.post_hides h WHERE h.user_id=actor AND h.post_id=p.id)
    UNION ALL
    SELECT m.id,m.owner_id,true,m.created_at FROM public.shared_moments m WHERE (wanted IS NULL OR m.id=ANY(wanted))
      AND m.status='active' AND EXISTS(SELECT FROM public.shared_moment_memberships a
        WHERE a.moment_id=m.id AND a.user_id=actor AND a.status='accepted')
  )
  SELECT coalesce(jsonb_agg(s.id ORDER BY s.released DESC,s.id ASC),'[]'::jsonb)
  FROM sources s WHERE ((ranked AND s.discovery) OR EXISTS(SELECT FROM public.user_follows f WHERE f.follower_id=actor AND f.following_id=s.author_id) OR public.roam_follows_publication(actor,s.id))
    AND NOT EXISTS(SELECT FROM public.user_mutes m WHERE m.muter_id=actor AND m.muted_id=s.author_id)
    AND NOT EXISTS(SELECT FROM public.rank_events h WHERE h.user_id=actor AND h.surface='wall' AND h.event_type='ranking_item_hidden'
      AND h.item_id::text=s.id::text AND h.served_at>=statement_timestamp()-interval '90 days')
$$;
REVOKE ALL ON FUNCTION public.roam_home_ids(uuid,uuid[],text,integer,boolean,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_home_ids(uuid,uuid[],text,integer,boolean,boolean) TO service_role;
CREATE FUNCTION public.roam_gem_ids(actor uuid,city_key text,category_key text,lat float8,lng float8,wanted uuid[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(g.id ORDER BY g.created_at DESC,g.id DESC),'[]'::jsonb)
  FROM public.hidden_gems g LEFT JOIN public.profiles h ON h.id=g.submitted_by
  WHERE (wanted IS NULL OR g.id=ANY(wanted)) AND g.status='active'
    AND g.canonical_place_id IS NOT NULL AND g.source_type IS DISTINCT FROM 'ai_generated_generic'
    AND (g.moderation_status IS NULL OR g.moderation_status IN ('active','approved'))
    AND (g.submitted_by=actor OR (g.visibility='public' AND g.sensitivity_level='public'))
    AND (g.submitted_by IS NULL OR (h.account_status='active' AND NOT authz.is_blocked(actor,g.submitted_by)
      AND NOT EXISTS(SELECT FROM public.user_mutes m WHERE m.muter_id=actor AND m.muted_id=g.submitted_by)
      AND (g.submitted_by=actor OR NOT h.is_private OR EXISTS(SELECT FROM public.user_follows f WHERE f.follower_id=actor AND f.following_id=g.submitted_by))))
    AND (city_key IS NULL OR lower(btrim(g.city))=lower(btrim(city_key)))
    AND (category_key IS NULL OR g.category=category_key)
    AND (lat IS NULL OR public.st_dwithin(g.geog,public.st_setsrid(public.st_makepoint(lng,lat),4326)::public.geography,25000))
$$;
REVOKE ALL ON FUNCTION public.roam_gem_ids(uuid,text,text,float8,float8,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_gem_ids(uuid,text,text,float8,float8,uuid[]) TO service_role;
COMMIT;
