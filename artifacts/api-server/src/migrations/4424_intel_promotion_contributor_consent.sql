-- 4424_intel_promotion_contributor_consent.sql
-- Tested by src/test/intelPromotionContributorConsent.pglite.test.ts.
-- Rollback: db/rollback/2026-12-26-4424-intel-promotion-contributor-consent-rollback.sql.
-- How to apply: docs/qualification/intel-promotion-consent/apply-4424.md.
--
-- 2174's system_promote_admissible_intel_claims looks for consent with `c.user_id = o.actor_id`. Since 3002,
-- intel_observations.actor_id holds a contributor token that changes every 7 days and never the account id, so that
-- join matches nothing: no report becomes a claim, and no error says so.
--
-- The same function with another consent lookup. An observation counts as consented when its actor_id is the account id
-- of a consenting person or that person's token in any epoch that still has a pepper, as in 3310's
-- intel_consented_contributor_tokens. It is a join inside the database and not a call to that function, which refuses
-- more than 5000 ids. The tokens are derived once per run (MATERIALIZED), whatever the number of observations.
--
-- One condition is new, because the dead join hid the need for it: `o.subject_id IS NOT NULL`. 3002 also made it
-- possible to store an observation without a place, and a claim must have one (intel_claims.subject_id is NOT NULL).
-- Without the condition one such observation makes every run fail. IntelCaptureService.proposeClaim refuses them too.
--
-- Unchanged: signature, SECURITY DEFINER, empty search_path, EXECUTE for service_role only, moderation, freshness,
-- next_move, one live claim per place, zone and type. The function returns a number and writes no contributor id.
-- intel_contributor_pepper gets no grant: the function reads it as its owner.
--
-- Applying it promotes nothing by itself. The scheduler calls the function every five minutes while
-- intel_claim_projection_crowd is on, and then every unexpired report of a consenting person is taken at once.
BEGIN;

DO $pre$
DECLARE
  installed text;
BEGIN
  IF to_regclass('public.intel_contributor_pepper') IS NULL
     OR to_regprocedure('public.intel_contributor_token_for_pepper(uuid, integer, text)') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4424): the contributor tokens of 3002_intel_contribution_identity.sql are missing';
  END IF;
  IF to_regclass('public.intel_contribution_consent') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4424): public.intel_contribution_consent is missing; 2172 creates it';
  END IF;
  IF to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4424): role service_role is missing, so nothing could call the function';
  END IF;
  -- Only 2174's body, or this file's own when it is applied again, may be replaced. Compared without comments and
  -- white space: portava-ci holds 2174's statements without its comments.
  SELECT md5(regexp_replace(prosrc, '--[^\n]*|\s+', '', 'g')) INTO installed FROM pg_proc
   WHERE oid = to_regprocedure('public.system_promote_admissible_intel_claims(timestamptz)');
  IF installed IS NULL OR installed NOT IN ('83ddbc960d77d1af158b80960fe1e33a', '3266af99a80314f68255e528ab7ff734') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4424): system_promote_admissible_intel_claims is not the function of 2174 (found %)',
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
  WITH consented AS MATERIALIZED (
    -- Every id under which a report of a consenting person can be stored. It stays inside this statement.
    SELECT id.contributor_id
    FROM public.intel_contribution_consent c
    CROSS JOIN LATERAL (
      SELECT c.user_id AS contributor_id                        -- stored before 3002
      UNION ALL
      SELECT public.intel_contributor_token_for_pepper(c.user_id, p.epoch, p.pepper)
      FROM public.intel_contributor_pepper p                    -- one token per live epoch
    ) id
    WHERE c.enabled = true
      AND c.withdrawn_at IS NULL                                -- valid current consent
  )
  SELECT DISTINCT ON (o.subject_id, coalesce(o.zone_id, ''), o.claim_type)
    o.subject_kind, o.subject_id, o.zone_id, o.claim_type, o.value, 'active',
    1, o.observed_at, o.expires_at, NULL::timestamptz, 'system'
  FROM public.intel_observations o
  JOIN consented ON consented.contributor_id = o.actor_id
  WHERE o.moderation_state IN ('pending', 'allowed')            -- admissible moderation
    AND o.expires_at IS NOT NULL AND o.expires_at > p_now       -- fresh
    AND o.claim_type <> 'experience.next_move'                  -- aggregate-only: never single-user
    AND o.subject_id IS NOT NULL                                -- a claim is about a place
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
  'Service-owned automatic promotion (2174, consent lookup of 4424): creates one active (promotion_source=''system'') anchor claim per (subject, zone, claim_type) that has an admissible, fresh, consented observation about a place and no existing live claim. Consent is found by account id or by the contributor token of any live epoch (3002). Idempotent (partial unique index + NOT EXISTS + ON CONFLICT DO NOTHING). Does NOT bypass moderation/consent/freshness, and does NOT touch the downstream privacy/confidence/serving gates. Returns a count, never a contributor. service_role only.';

DO $post$
DECLARE
  f pg_proc%ROWTYPE;
BEGIN
  SELECT * INTO f FROM pg_proc
   WHERE oid = to_regprocedure('public.system_promote_admissible_intel_claims(timestamptz)');
  IF f.oid IS NULL OR f.prorettype <> 'bigint'::regtype OR f.proretset THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4424): the function is missing or returns something else than one number';
  END IF;
  IF NOT f.prosecdef OR f.proconfig IS DISTINCT FROM ARRAY['search_path=""'] THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4424): the function is not SECURITY DEFINER with an empty search_path';
  END IF;
  IF position('public.intel_contributor_token_for_pepper(c.user_id' IN f.prosrc) = 0 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4424): the consent lookup does not know the contributor tokens';
  END IF;
  -- Row security hides the peppers from an owner that is neither their owner nor exempt. The function would then find
  -- no token, promote nothing and raise nothing, which is the fault this file repairs.
  IF NOT has_table_privilege(f.proowner, 'public.intel_contributor_pepper', 'SELECT') OR NOT EXISTS (
       SELECT 1 FROM pg_class t, pg_roles r
        WHERE t.oid = 'public.intel_contributor_pepper'::regclass AND r.oid = f.proowner
          AND (r.rolsuper OR r.rolbypassrls OR (t.relowner = r.oid AND NOT t.relforcerowsecurity))) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4424): the owner of the function cannot read the peppers';
  END IF;
  IF NOT has_function_privilege('service_role', f.oid, 'EXECUTE') OR f.proacl IS NULL OR EXISTS (
       SELECT 1 FROM aclexplode(f.proacl) g
        WHERE g.grantee NOT IN (f.proowner, 'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4424): EXECUTE must be held by service_role and nobody else';
  END IF;
  IF EXISTS (
       SELECT 1 FROM pg_class t CROSS JOIN LATERAL aclexplode(t.relacl) g
        WHERE t.oid = 'public.intel_contributor_pepper'::regclass AND g.grantee <> t.relowner) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4424): somebody holds a privilege on intel_contributor_pepper';
  END IF;
END $post$;

COMMIT;
