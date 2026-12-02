-- Profiles can have a chosen display name distinct from their legacy name.
-- Search both under the existing name-disclosure gate, before paging.
BEGIN;

DO $index$
DECLARE
  trgm_schema name;
BEGIN
  SELECT n.nspname INTO STRICT trgm_schema FROM pg_extension e
    JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_trgm';
  EXECUTE format(
    'CREATE INDEX IF NOT EXISTS profiles_discovery_fold_display_name_trgm ON public.profiles USING gin (public.discovery_fold_people_name(display_name) %I.gin_trgm_ops) WHERE account_status = ''active''',
    trgm_schema);
END $index$;

CREATE OR REPLACE FUNCTION public.discovery_people_name_matches(p_query text, p_viewer uuid DEFAULT NULL)
RETURNS SETOF public.discovery_people_candidate_rows
LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  SELECT p.id, p.handle, p.username, visible.shown_name, visible.shown_display_name, p.avatar_url,
    p.is_private, p.home_city, p.home_country, p.account_status, p.spoken_languages,
    p.interests, p.verified, p.is_official, p.show_profile_picture_publicly, p.buddy_verified_at,
    CASE
      WHEN lower(p_query) IN (lower(visible.shown_display_name),lower(visible.shown_name),lower(p.handle),lower(p.username)) THEN 0
      WHEN q.folded IN (public.discovery_fold_people_name(visible.shown_display_name),public.discovery_fold_people_name(visible.shown_name),
        public.discovery_fold_people_name(p.handle),public.discovery_fold_people_name(p.username)) THEN 1
      WHEN starts_with(public.discovery_fold_people_name(visible.shown_display_name), q.folded)
        OR starts_with(public.discovery_fold_people_name(visible.shown_name), q.folded)
        OR starts_with(public.discovery_fold_people_name(p.handle), q.folded)
        OR starts_with(public.discovery_fold_people_name(p.username), q.folded) THEN 2
      ELSE 3
    END AS match_rank,
    lower(coalesce(visible.shown_display_name, visible.shown_name, p.handle, p.username)) AS match_label
  FROM public.profiles p
  LEFT JOIN public.profile_privacy_settings privacy ON privacy.user_id = p.id
  CROSS JOIN LATERAL (
    SELECT CASE WHEN privacy.show_real_name IS TRUE THEN p.name END AS shown_name,
      CASE WHEN privacy.show_real_name IS TRUE THEN p.display_name END AS shown_display_name
  ) visible
  CROSS JOIN LATERAL (SELECT public.discovery_fold_people_name(p_query) AS folded) q
  CROSS JOIN LATERAL (SELECT '%' || replace(replace(replace(q.folded, '!', '!!'), '%', '!%'), '_', '!_') || '%' AS needle) pattern
  WHERE p.account_status = 'active'
    AND privacy.allow_profile_discovery IS DISTINCT FROM false
    AND p_query IS NOT NULL
    AND p.id IS DISTINCT FROM p_viewer
    AND NOT EXISTS (SELECT FROM public.blocks b WHERE b.blocker_id=p_viewer AND b.blocked_id=p.id)
    AND NOT EXISTS (SELECT FROM public.blocks b WHERE b.blocker_id=p.id AND b.blocked_id=p_viewer)
    AND NOT EXISTS (SELECT FROM public.user_privacy_settings age WHERE age.user_id=p.id AND age.age_restriction_enabled IS TRUE)
    -- The same suppression reasons as resolveInvisibleMode; an absent preference row is visible.
    AND NOT EXISTS (
      SELECT FROM public.location_preferences loc WHERE loc.user_id=p.id AND
        (loc.location_mode='off' OR loc.sharing_paused IS TRUE OR loc.discovery_visibility::text IN ('nobody','no_location','none'))
    )
    AND ((privacy.show_real_name IS TRUE AND (public.discovery_fold_people_name(p.name) LIKE pattern.needle ESCAPE '!'
        OR public.discovery_fold_people_name(p.display_name) LIKE pattern.needle ESCAPE '!'))
      OR public.discovery_fold_people_name(p.handle) LIKE pattern.needle ESCAPE '!'
      OR public.discovery_fold_people_name(p.username) LIKE pattern.needle ESCAPE '!')
  ORDER BY match_rank, match_label, p.id
$$;
-- Preserve the service-only RPC restriction from 4028 on every application.
REVOKE ALL ON FUNCTION public.discovery_people_name_matches(text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discovery_people_name_matches(text,uuid) TO service_role;

COMMIT;
