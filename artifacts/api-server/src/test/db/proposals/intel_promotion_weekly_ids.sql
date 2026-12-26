-- PROPOSAL, not a migration. Unnumbered; the integration owner assigns a number. It needs 2174 and 3002 and changes
-- nothing else. Nothing applies this file except intelPromotionWeeklyIds.db.test.ts.
--
-- system_promote_admissible_intel_claims (2174) turns people's reports into the claims that live information is built
-- from. It looked for the reporter's consent with `c.user_id = o.actor_id`. Since 3002 that column holds a contributor
-- token that changes every 7 days, never the account id. The two never meet and nothing fails: the function answers 0
-- and promotes nothing.
--
-- WHAT CHANGES, in that one function:
--   1. Consent is looked up by the ids a consenting account can be stored under: the account id, as before, and its
--      token of each week. The ids are derived from consenting accounts, never the other way round, and none of them
--      leaves the function: it still returns a number.
--   2. A report without a place is left out. 3002 allows subject_id to be NULL for a crowd that belongs to no place;
--      intel_claims.subject_id does not. Without this line one such report would fail the whole run, every run. The
--      server refuses to make a claim of it too (IntelCaptureService.proposeClaim, unresolved_subject).
-- The other conditions of 2174 (moderation, freshness, no aggregate-only type, one live claim for each place, zone and
-- type), its rights and its signature stay.
--
-- WHICH WEEKS. Deriving an id costs about 7 microseconds, and there is one more week every week, so only those are
-- derived that a waiting report can carry: from the week in which the oldest one was received. A report gets the id of
-- the week it is received in. Those that existed when 3002 was applied got the id of that week, which is later. With
-- nothing waiting, none is derived. 3310's intel_consented_contributor_tokens answers the same question for ids it is
-- given, but refuses more than 5000 of them; a run must not stop because many people reported.
--
-- FIRST RUN. Applying this promotes nothing by itself. The server runs the function every 5 minutes while the flag
-- intel_claim_projection_crowd is on, so what is waiting then becomes claims within minutes, at most one for each place,
-- zone and type. Only reports that have not expired count: most kinds last minutes or hours, the longest are 7 days
-- (price.cover), 14 (access.reservation) and 21 (access.dress). intel_promotion_weekly_ids.report.sql counts them
-- beforehand. A claim is not yet shown to anybody: the thresholds for privacy and confidence come after it.
--
-- LOCK: none on a table. Rollback: intel_promotion_weekly_ids.rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
DECLARE installed text := (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc
  WHERE oid=to_regprocedure('public.system_promote_admissible_intel_claims(timestamptz)'));
BEGIN
  IF installed IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (intel promotion): system_promote_admissible_intel_claims does not exist; apply 2174 first'; END IF;
  IF to_regclass('public.intel_contributor_pepper') IS NULL
     OR to_regprocedure('public.intel_contributor_token_for_pepper(uuid,integer,text)') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (intel promotion): 3002 is not applied, and without it the function of 2174 is right'; END IF;
  -- 2174's function, or this one from an earlier apply. Anything else was changed by somebody and is not overwritten.
  IF installed NOT IN ('f1c97bb3af79bc77340d8a3383b903a204f8ebd26044cb44fba07b1ed5577bbb','d66793fbb2735a325fdfa539b8af755a17ebda76c479c960b736c7c0dc9875d1') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (intel promotion): the installed function is neither the one of 2174 nor this one (%)', installed
      USING HINT='Compare it with 2174 and decide which one stays.'; END IF;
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
  WITH waiting AS MATERIALIZED (
    SELECT o.actor_id, o.subject_kind, o.subject_id, o.zone_id, o.claim_type, o.value,
           o.observed_at, o.expires_at, o.received_at
    FROM public.intel_observations o
    WHERE o.moderation_state IN ('pending', 'allowed')            -- admissible moderation
      AND o.expires_at IS NOT NULL AND o.expires_at > p_now       -- fresh
      AND o.claim_type <> 'experience.next_move'                  -- aggregate-only: never single-user
      AND o.subject_id IS NOT NULL                                -- a claim is about a place (3002)
      AND o.actor_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.intel_claims a
        WHERE a.subject_id = o.subject_id
          AND coalesce(a.zone_id, '') = coalesce(o.zone_id, '')
          AND a.claim_type = o.claim_type
          AND a.status IN ('active', 'conflicting')
      )
  ), consenting AS MATERIALIZED (
    SELECT c.user_id
    FROM public.intel_contribution_consent c
    WHERE c.enabled = true
      AND c.withdrawn_at IS NULL                                  -- valid current consent
  ), stored_as AS MATERIALIZED (
    SELECT c.user_id AS actor_id FROM consenting c
    UNION ALL
    SELECT public.intel_contributor_token_for_pepper(c.user_id, p.epoch, p.pepper)
    FROM public.intel_contributor_pepper p
    CROSS JOIN consenting c
    WHERE p.epoch >= (SELECT floor(extract(epoch FROM min(w.received_at)) / 604800) FROM waiting w)
  )
  SELECT DISTINCT ON (o.subject_id, coalesce(o.zone_id, ''), o.claim_type)
    o.subject_kind, o.subject_id, o.zone_id, o.claim_type, o.value, 'active',
    1, o.observed_at, o.expires_at, NULL::timestamptz, 'system'
  FROM waiting o
  WHERE o.actor_id IN (SELECT s.actor_id FROM stored_as s)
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
  'Service-owned automatic promotion (2174): creates one active (promotion_source=''system'') anchor claim per (subject, zone, claim_type) that has an admissible, fresh, consented observation of a place and no existing live claim. Recognises the reporter by the weekly contributor tokens of 3002. Idempotent. Does NOT bypass moderation/consent/freshness, and does NOT touch the downstream privacy/confidence/serving gates. service_role only.';

DO $post$
DECLARE f pg_proc := (SELECT p FROM pg_proc p WHERE p.oid='public.system_promote_admissible_intel_claims(timestamptz)'::regprocedure);
BEGIN
  IF encode(sha256(convert_to(f.prosrc,'UTF8')),'hex') <> 'd66793fbb2735a325fdfa539b8af755a17ebda76c479c960b736c7c0dc9875d1' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (intel promotion): the installed function is not the one of this file'; END IF;
  IF NOT f.prosecdef OR f.proconfig IS DISTINCT FROM ARRAY['search_path=""'] THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (intel promotion): SECURITY DEFINER with an empty search_path is gone'; END IF;
  IF NOT has_function_privilege('service_role', f.oid, 'EXECUTE')
     OR has_function_privilege('anon', f.oid, 'EXECUTE') OR has_function_privilege('authenticated', f.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (intel promotion): service_role alone may run it'; END IF;
  -- It runs as its owner, who has to be able to read the weekly secrets. If not, every run would fail.
  IF NOT has_table_privilege(f.proowner, 'public.intel_contributor_pepper', 'SELECT') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (intel promotion): the owner of the function cannot read intel_contributor_pepper'; END IF;
END $post$;
COMMIT;
