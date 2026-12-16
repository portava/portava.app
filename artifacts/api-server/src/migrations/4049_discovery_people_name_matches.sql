-- Rumazi owner decision 13. Only the service may retrieve candidates; the routes apply
-- their current viewer-specific identity, Invisible, block, age and audience checks.
BEGIN;

CREATE OR REPLACE FUNCTION public.discovery_fold_people_name(p_name text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT replace(replace(replace(lower(translate(p_name, 'ẞÆŒ', 'ßæœ')), 'ß', 'ss'), 'æ', 'ae'), 'œ', 'oe')
$$;

-- Earlier migrations install pg_trgm. Some deployments keep its operator class in
-- public and others in extensions. Use its actual namespace in each index.
DO $indexes$
DECLARE
  trgm_schema name;
  col name;
BEGIN
  SELECT n.nspname INTO STRICT trgm_schema FROM pg_extension e
    JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_trgm';
  FOREACH col IN ARRAY ARRAY['name','handle','username'] LOOP
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS %I ON public.profiles USING gin (public.discovery_fold_people_name(%I) %I.gin_trgm_ops) WHERE account_status = ''active''',
      'profiles_discovery_fold_' || col || '_trgm', col, trgm_schema);
  END LOOP;
END $indexes$;

-- A named row type lets PostgREST filter and order the RPC results. The view
-- defines the columns without exposing another route to profile records.
CREATE OR REPLACE VIEW public.discovery_people_candidate_rows WITH (security_invoker=true) AS
SELECT p.id,p.handle,p.username,p.name,p.display_name,p.avatar_url,p.is_private,p.home_city,p.home_country,
  p.account_status,p.spoken_languages,p.interests,p.verified,p.is_official,p.show_profile_picture_publicly,
  p.buddy_verified_at,0::integer AS match_rank,''::text AS match_label
FROM public.profiles p WHERE false;
REVOKE ALL ON public.discovery_people_candidate_rows FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.discovery_people_candidate_rows TO service_role;

DROP FUNCTION IF EXISTS public.discovery_people_name_matches(text);
DROP FUNCTION IF EXISTS public.discovery_people_name_matches(text,uuid);
CREATE FUNCTION public.discovery_people_name_matches(p_query text, p_viewer uuid DEFAULT NULL)
RETURNS SETOF public.discovery_people_candidate_rows
LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  SELECT p.id, p.handle, p.username, visible.shown_name, p.display_name, p.avatar_url,
    p.is_private, p.home_city, p.home_country, p.account_status, p.spoken_languages,
    p.interests, p.verified, p.is_official, p.show_profile_picture_publicly, p.buddy_verified_at,
    CASE
      WHEN lower(p_query) IN (lower(visible.shown_name),lower(p.handle),lower(p.username)) THEN 0
      WHEN q.folded IN (public.discovery_fold_people_name(visible.shown_name),
        public.discovery_fold_people_name(p.handle),public.discovery_fold_people_name(p.username)) THEN 1
      WHEN starts_with(public.discovery_fold_people_name(visible.shown_name), q.folded)
        OR starts_with(public.discovery_fold_people_name(p.handle), q.folded)
        OR starts_with(public.discovery_fold_people_name(p.username), q.folded) THEN 2
      ELSE 3
    END AS match_rank,
    lower(coalesce(visible.shown_name, p.handle, p.username)) AS match_label
  FROM public.profiles p
  LEFT JOIN public.profile_privacy_settings privacy ON privacy.user_id = p.id
  CROSS JOIN LATERAL (SELECT CASE WHEN privacy.show_real_name IS TRUE THEN p.name END AS shown_name) visible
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
    AND ((privacy.show_real_name IS TRUE AND public.discovery_fold_people_name(p.name) LIKE pattern.needle ESCAPE '!')
      OR public.discovery_fold_people_name(p.handle) LIKE pattern.needle ESCAPE '!'
      OR public.discovery_fold_people_name(p.username) LIKE pattern.needle ESCAPE '!')
  ORDER BY match_rank, match_label, p.id
$$;
-- The signed-in profile owner and the service can write indexed names.
REVOKE ALL ON FUNCTION public.discovery_fold_people_name(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discovery_fold_people_name(text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.discovery_people_name_matches(text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discovery_people_name_matches(text,uuid) TO service_role;

COMMIT;
