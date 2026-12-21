-- Raw membership reads recheck the same current place and registry approval as the Trail API.
BEGIN;
CREATE OR REPLACE FUNCTION authz.trail_member_source_visible(p_member_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO pg_catalog, public
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.content_trails m JOIN public.trails t ON t.id = m.trail_id
    WHERE m.id = p_member_id AND (SELECT auth.uid()) IS NOT NULL
      AND t.lifecycle_status <> 'archived' AND authz.trail_review_visible(t.id)
      AND (m.contributor_id IS NULL OR NOT public.viewer_is_blocked(m.contributor_id))
      AND CASE m.source_type
      WHEN 'post' THEN EXISTS (
        SELECT 1 FROM public.posts p JOIN public.profiles author ON author.id = p.author_id
        WHERE p.id = m.source_id AND author.is_private IS FALSE AND author.passport_visibility = 'public'
          AND author.account_status NOT IN ('deactivated','pending_deletion','deleted')
          AND NOT EXISTS (SELECT FROM public.profile_privacy_settings settings
            WHERE settings.user_id = author.id AND settings.profile_visibility IS DISTINCT FROM 'public')
          AND NOT public.viewer_is_blocked(p.author_id)
          AND coalesce(p.visibility, 'public') = 'public' AND coalesce(p.status, 'active') = 'active'
          AND coalesce(p.post_status, 'published') = 'published'
          AND p.deleted_at IS NULL AND p.tombstoned_at IS NULL
          AND (p.publish_at IS NULL OR p.publish_at <= now())
      )
      WHEN 'event' THEN EXISTS (
        SELECT 1 FROM public.events e WHERE e.id = m.source_id
          AND NOT public.viewer_is_blocked(e.host_id)
          AND e.visibility = 'public' AND e.state IN ('open', 'full', 'waitlist', 'started', 'completed')
          AND (e.host_id = (SELECT auth.uid()) OR (
            e.verified_only IS NOT TRUE AND e.trust_score_min IS NULL AND e.age_min IS NULL AND e.age_max IS NULL
            AND NOT EXISTS (SELECT 1 FROM public.event_roles b WHERE b.event_id = e.id
              AND b.user_id = (SELECT auth.uid()) AND b.role = 'banned')
          ))
      )
      WHEN 'route' THEN EXISTS (
        SELECT 1 FROM public.route_plans r WHERE r.id = m.source_id
          AND r.owner_user_id = (SELECT auth.uid()) AND r.status IN ('active', 'completed')
      )
      WHEN 'place' THEN EXISTS (
        SELECT 1 FROM (VALUES (m.source_id)) AS source(id)
          LEFT JOIN public.places canonical ON canonical.id = source.id
          LEFT JOIN public.discovery_places community ON community.id = source.id
        WHERE CASE WHEN canonical.id IS NOT NULL THEN
            canonical.status = 'active' AND canonical.merged_into_place_id IS NULL
          ELSE community.status = 'active'
            AND (community.submitted_by IS NULL OR NOT public.viewer_is_blocked(community.submitted_by))
            AND NOT EXISTS (SELECT 1 FROM public.profiles submitter
              WHERE submitter.id = community.submitted_by
                AND submitter.account_status IN ('deactivated','pending_deletion','deleted'))
          END
          AND public.discovery_place_is_visible(source.id, community.canonical_location_id, community.osm_id)
          AND (community.osm_id IS NULL OR (
            community.osm_id ~ '^(osm/)?(node|way|relation)/[0-9]+$'
            -- Legacy prefixed IDs can coexist with the plain key. The sibling
            -- may be governed via its own UUID or a different canonical link.
            AND NOT EXISTS (SELECT 1 FROM public.discovery_places sibling
              WHERE sibling.osm_id = regexp_replace(community.osm_id, '^osm/', '')
                AND sibling.id <> source.id
                AND NOT public.discovery_place_is_visible(sibling.id, sibling.canonical_location_id, sibling.osm_id))
          ))
      )
      ELSE false
    END
  )
$fn$;
REVOKE ALL ON FUNCTION authz.trail_member_source_visible(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION authz.trail_member_source_visible(uuid) TO authenticated, service_role;

COMMIT;
