-- File or replay one open report. Older duplicate cases and every resolution
-- remain part of moderation history. This migration rewrites no report rows.
BEGIN;

-- Direct reads and the service-authenticated reporting route use one source
-- audience. Only the service can name another viewer; client RLS binds auth.uid().
CREATE OR REPLACE FUNCTION authz.trail_member_source_visible_for(p_member_id uuid, p_viewer uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO pg_catalog, public
AS $fn$
  WITH blocked AS NOT MATERIALIZED (
    SELECT b.blocked_id AS id FROM public.blocks b WHERE b.blocker_id = p_viewer
    UNION ALL
    SELECT b.blocker_id FROM public.blocks b WHERE b.blocked_id = p_viewer
  )
  SELECT EXISTS (
    SELECT 1 FROM public.content_trails m JOIN public.trails t ON t.id = m.trail_id
    WHERE m.id = p_member_id AND p_viewer IS NOT NULL
      AND t.lifecycle_status <> 'archived' AND (t.review_state = 'approved' OR t.created_by = p_viewer)
      AND (m.contributor_id IS NULL OR NOT EXISTS (SELECT FROM blocked WHERE id = m.contributor_id))
      AND CASE m.source_type
      WHEN 'post' THEN EXISTS (
        SELECT 1 FROM public.posts p JOIN public.profiles author ON author.id = p.author_id
        WHERE p.id = m.source_id AND author.is_private IS FALSE AND author.passport_visibility = 'public'
          AND author.account_status NOT IN ('deactivated','pending_deletion','deleted')
          AND NOT EXISTS (SELECT FROM public.profile_privacy_settings settings
            WHERE settings.user_id = author.id AND settings.profile_visibility IS DISTINCT FROM 'public')
          AND NOT EXISTS (SELECT FROM blocked WHERE id = p.author_id)
          AND coalesce(p.visibility, 'public') = 'public' AND coalesce(p.status, 'active') = 'active'
          AND coalesce(p.post_status, 'published') = 'published'
          AND p.deleted_at IS NULL AND p.tombstoned_at IS NULL
          AND (p.publish_at IS NULL OR p.publish_at <= now())
      )
      WHEN 'event' THEN EXISTS (
        SELECT 1 FROM public.events e WHERE e.id = m.source_id
          AND NOT EXISTS (SELECT FROM blocked WHERE id = e.host_id)
          AND NOT EXISTS (SELECT FROM public.profiles host WHERE host.id = e.host_id
            AND host.account_status IN ('deactivated','pending_deletion','deleted'))
          AND e.visibility = 'public' AND e.state IN ('open', 'full', 'waitlist', 'started', 'completed')
          AND (e.host_id = p_viewer OR (
            e.verified_only IS NOT TRUE AND e.trust_score_min IS NULL AND e.age_min IS NULL AND e.age_max IS NULL
            AND NOT EXISTS (SELECT 1 FROM public.event_roles b WHERE b.event_id = e.id
              AND b.user_id = p_viewer AND b.role = 'banned')
          ))
      )
      WHEN 'route' THEN EXISTS (
        SELECT 1 FROM public.route_plans r WHERE r.id = m.source_id
          AND r.owner_user_id = p_viewer AND r.status IN ('active', 'completed')
          AND NOT EXISTS (SELECT FROM public.profiles owner_profile WHERE owner_profile.id = r.owner_user_id
            AND owner_profile.account_status IN ('deactivated','pending_deletion','deleted'))
      )
      WHEN 'place' THEN EXISTS (
        SELECT 1 FROM (VALUES (m.source_id)) AS source(id)
          LEFT JOIN public.places canonical ON canonical.id = source.id
          LEFT JOIN public.discovery_places community ON community.id = source.id
        WHERE CASE WHEN canonical.id IS NOT NULL THEN
            canonical.status = 'active' AND canonical.merged_into_place_id IS NULL
          ELSE community.status = 'active'
            AND (community.submitted_by IS NULL OR NOT EXISTS (SELECT FROM blocked WHERE id = community.submitted_by))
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
REVOKE ALL ON FUNCTION authz.trail_member_source_visible_for(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION authz.trail_member_source_visible_for(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION authz.trail_member_source_visible(p_member_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, public
AS $fn$
  SELECT authz.trail_member_source_visible_for(p_member_id, (SELECT auth.uid()))
$fn$;

CREATE OR REPLACE FUNCTION public.trail_file_report(
  p_trail_id uuid, p_reporter_id uuid, p_reason text, p_content_trail_id uuid
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path TO pg_catalog, public
AS $fn$
BEGIN
  IF p_reporter_id IS NULL OR p_reason IS NULL OR
     p_reason NOT IN ('unrelated_content','duplicate_trail','wrong_place_link','stale','abuse') THEN
    RAISE EXCEPTION 'invalid Trail report' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws(':', 'trail-report', p_trail_id,
    p_reporter_id, p_reason, coalesce(p_content_trail_id::text,'trail')),0));

  -- Keep the target on this approved Trail until commit, including during
  -- concurrent moderation that moves a membership, archives or merges a Trail.
  PERFORM 1 FROM public.trails WHERE id = p_trail_id
    AND review_state = 'approved' AND lifecycle_status <> 'archived' FOR SHARE;
  IF NOT FOUND THEN RETURN 'unknown'; END IF;
  IF p_content_trail_id IS NOT NULL THEN
    PERFORM 1 FROM public.content_trails WHERE id = p_content_trail_id AND trail_id = p_trail_id FOR SHARE;
    -- Check before inspecting prior reports to make a withdrawn target
    -- indistinguishable from a nonexistent membership, including on replay.
    IF NOT FOUND OR NOT authz.trail_member_source_visible_for(p_content_trail_id, p_reporter_id) THEN
      RETURN 'unknown';
    END IF;
  END IF;

  PERFORM 1 FROM public.trail_reports WHERE trail_id = p_trail_id AND reported_by = p_reporter_id
    AND reason = p_reason AND content_trail_id IS NOT DISTINCT FROM p_content_trail_id
    AND resolution IS NULL LIMIT 1 FOR SHARE;
  IF FOUND THEN RETURN 'duplicate'; END IF;

  INSERT INTO public.trail_reports(trail_id, reported_by, reason, content_trail_id)
    VALUES (p_trail_id, p_reporter_id, p_reason, p_content_trail_id);
  RETURN 'reported';
END
$fn$;

REVOKE ALL ON FUNCTION public.trail_file_report(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trail_file_report(uuid, uuid, text, uuid) TO service_role;
COMMIT;
