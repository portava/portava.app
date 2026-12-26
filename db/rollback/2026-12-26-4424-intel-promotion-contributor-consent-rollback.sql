-- Rollback of 4424_intel_promotion_contributor_consent.sql: puts back the function of 2174, word for word.
-- With 3002 applied that function finds no consent and promotes nothing, and no error says so. Use it only to stop the
-- promotion of reports; switching intel_claim_projection_crowd off stops it too and can be undone faster.
-- Claims that were already promoted stay as they are. No other object, row or grant changes.
BEGIN;

DO $pre$
DECLARE
  installed text;
BEGIN
  -- Compared without comments and white space, as in 4424.
  SELECT md5(regexp_replace(prosrc, '--[^\n]*|\s+', '', 'g')) INTO installed FROM pg_proc
   WHERE oid = to_regprocedure('public.system_promote_admissible_intel_claims(timestamptz)');
  IF installed IS NULL OR installed NOT IN ('3266af99a80314f68255e528ab7ff734', '83ddbc960d77d1af158b80960fe1e33a') THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4424): system_promote_admissible_intel_claims is not the function of 4424 (found %)',
      coalesce(installed, 'none');
  END IF;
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

REVOKE ALL ON FUNCTION public.system_promote_admissible_intel_claims(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.system_promote_admissible_intel_claims(timestamptz) FROM anon;
REVOKE ALL ON FUNCTION public.system_promote_admissible_intel_claims(timestamptz) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.system_promote_admissible_intel_claims(timestamptz) TO service_role;

COMMENT ON FUNCTION public.system_promote_admissible_intel_claims(timestamptz) IS
  'Service-owned automatic promotion: creates one active (promotion_source=''system'') anchor claim per (subject, zone, claim_type) that has an admissible, fresh, consented observation and no existing live claim. Idempotent (partial unique index + NOT EXISTS + ON CONFLICT DO NOTHING). Does NOT bypass moderation/consent/freshness, and does NOT touch the downstream privacy/confidence/serving gates. service_role only.';

DO $post$
BEGIN
  IF (SELECT md5(regexp_replace(prosrc, '--[^\n]*|\s+', '', 'g')) FROM pg_proc
        WHERE oid = to_regprocedure('public.system_promote_admissible_intel_claims(timestamptz)'))
     IS DISTINCT FROM '83ddbc960d77d1af158b80960fe1e33a' THEN
    RAISE EXCEPTION 'ROLLBACK POSTCONDITION FAILED (4424): the function of 2174 is not back';
  END IF;
END $post$;

-- Clear only this receipt in the same transaction so a later replay can reinstall it.
DO $$ BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename = '4424_intel_promotion_contributor_consent.sql';
  END IF;
END $$;
COMMIT;
