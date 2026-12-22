BEGIN;
-- Read historical text links and UUID-backed links through the same place key.
CREATE FUNCTION public.roam_gem_link_uuid(link text) RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE WHEN link ~* '^([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$'
    THEN link::uuid END
$$;
CREATE INDEX hidden_gems_roam_place_key ON public.hidden_gems
  (public.roam_gem_link_uuid(canonical_place_id::text));

-- PostgREST computed field. The service reads it under the table's own privileges.
CREATE FUNCTION public.roam_gem_place_key(public.hidden_gems) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT public.roam_gem_link_uuid($1.canonical_place_id::text)
$$;
REVOKE ALL ON FUNCTION public.roam_gem_place_key(public.hidden_gems) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_gem_place_key(public.hidden_gems) TO service_role;

CREATE OR REPLACE FUNCTION public.roam_public_source(post_key uuid,place_key uuid,host_key uuid,viewer uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.posts s JOIN public.profiles h ON h.id=s.author_id
 JOIN public.places v ON v.id=place_key
 WHERE EXISTS (SELECT FROM public.feature_flags WHERE flag='roam_public_live_plans_enabled' AND enabled)
 AND s.location_privacy_mode='none'
 AND NOT EXISTS(SELECT FROM public.hidden_gems g WHERE public.roam_gem_link_uuid(g.canonical_place_id::text)=place_key AND g.sensitivity_level IS DISTINCT FROM 'public')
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
COMMIT;
