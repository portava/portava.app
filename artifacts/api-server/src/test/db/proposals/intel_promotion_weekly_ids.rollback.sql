-- PROPOSAL. Restores the function as 2174 left it. No stored state stops it, and claims that were promoted stay.
-- What comes back is the version with the defect: wherever 3002 is applied it promotes nothing and reports no error.
-- Run it before a rollback of 3002: the repaired function reads the table that 3002 made.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
DECLARE installed text := (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc
  WHERE oid=to_regprocedure('public.system_promote_admissible_intel_claims(timestamptz)'));
BEGIN
  IF installed IS NULL OR installed NOT IN ('f1c97bb3af79bc77340d8a3383b903a204f8ebd26044cb44fba07b1ed5577bbb','d66793fbb2735a325fdfa539b8af755a17ebda76c479c960b736c7c0dc9875d1') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (intel promotion): the installed function is neither the one of 2174 nor its repair (%)', installed
      USING HINT='Somebody changed it since. Decide which one stays.'; END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.system_promote_admissible_intel_claims(p_now timestamptz DEFAULT now())
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  n bigint;
BEGIN
  INSERT INTO public.intel_claims
    (subject_kind, subject_id, zone_id, claim_type, value, status,
     source_count, observed_at, expires_at, hard_expires_at, promotion_source)
  SELECT DISTINCT ON (o.subject_id, coalesce(o.zone_id, ''), o.claim_type)
    o.subject_kind, o.subject_id, o.zone_id, o.claim_type, o.value, 'active',
    1, o.observed_at, o.expires_at, NULL::timestamptz, 'system'
  FROM public.intel_observations o
  JOIN public.intel_contribution_consent c
    ON c.user_id = o.actor_id
   AND c.enabled = true
   AND c.withdrawn_at IS NULL                                   -- valid current consent
  WHERE o.moderation_state IN ('pending', 'allowed')            -- admissible moderation
    AND o.expires_at IS NOT NULL AND o.expires_at > p_now       -- fresh
    AND o.claim_type <> 'experience.next_move'                  -- aggregate-only: never single-user
    AND NOT EXISTS (
      SELECT 1 FROM public.intel_claims a
      WHERE a.subject_id = o.subject_id
        AND coalesce(a.zone_id, '') = coalesce(o.zone_id, '')
        AND a.claim_type = o.claim_type
        AND a.status IN ('active', 'conflicting')
    )
  ORDER BY o.subject_id, coalesce(o.zone_id, ''), o.claim_type, o.observed_at DESC
  ON CONFLICT (subject_id, (coalesce(zone_id, '')), claim_type)
    WHERE status IN ('active', 'conflicting')
    DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

COMMENT ON FUNCTION public.system_promote_admissible_intel_claims(timestamptz) IS
  'Service-owned automatic promotion: creates one active (promotion_source=''system'') anchor claim per (subject, zone, claim_type) that has an admissible, fresh, consented observation and no existing live claim. Idempotent (partial unique index + NOT EXISTS + ON CONFLICT DO NOTHING). Does NOT bypass moderation/consent/freshness, and does NOT touch the downstream privacy/confidence/serving gates. service_role only.';

DO $post$
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc
      WHERE oid='public.system_promote_admissible_intel_claims(timestamptz)'::regprocedure) <> 'f1c97bb3af79bc77340d8a3383b903a204f8ebd26044cb44fba07b1ed5577bbb' THEN
    RAISE EXCEPTION 'ROLLBACK POSTCONDITION FAILED (intel promotion): this is not the function of 2174'; END IF;
END $post$;
COMMIT;
