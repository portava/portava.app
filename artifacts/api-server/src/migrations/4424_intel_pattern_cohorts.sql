-- How many people are behind each typical pattern, counted inside the database. Tested by
-- src/test/db/intelPatternCohorts.db.test.ts. Rollback: db/rollback/2026-12-26-4424-intel-pattern-cohorts-rollback.sql.
--
-- The nightly pattern job (lib/intelPatternScheduler.ts) looks at up to 180 days of reports. Since 3002 the contributor id
-- stored with a report changes every 7 days, and only the database can say which ids belong to one person. 3310 answers
-- "who of these consents"; this answers "how many people are they", for many groups of reports in one call.
--
-- IN: four arrays of equal length, one entry per report: the group it belongs to, its stored contributor id, the number of
-- the value it reports, and when it was seen. The caller numbers groups and values itself.
-- OUT: one row of seven numbers per group: group, people, visits (person and UTC day), reports, days, value, votes.
--   * Only reports of people whose consent is valid now count, by the same rule as 3310.
--   * One vote per person, for the value they reported last. Most votes win; of equals, the lowest value number.
--   * A group with fewer than 15 people is left out (PRIVACY_THRESHOLD_V1.minUniqueActors in lib/intelContracts.ts). So the
--     answer cannot be used to find out whether two ids are one person.
-- It returns integer[]: no account and no contributor id fits into that. It writes nothing and makes no pepper.
--
-- COST: one digest per consenting account and stored week, for each call, whatever the number of reports. Measured on a small
-- server: 1.7 s for 10,000 accounts and 27 weeks. The job therefore sends many groups at a time.
-- ORDER: after 3002 and 3310. The job writes no pattern until this file is applied; it changes nothing for older servers.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF to_regclass('public.intel_contribution_consent') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4424): public.intel_contribution_consent does not exist (2172)'; END IF;
  IF to_regclass('public.intel_contributor_pepper') IS NULL
     OR to_regprocedure('public.intel_contributor_token_for_pepper(uuid, integer, text)') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4424): the contributor ids of 3002 are missing'; END IF;
  IF to_regprocedure('public.intel_consented_contributor_tokens(uuid[])') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4424): the consent bridge of 3310 is missing'; END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.intel_pattern_cohorts(
  p_group integer[], p_contributor uuid[], p_value integer[], p_at timestamptz[]
)
RETURNS integer[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_n   integer := coalesce(cardinality(p_group), 0);
  v_out integer[];
BEGIN
  IF v_n <> coalesce(cardinality(p_contributor), 0) OR v_n <> coalesce(cardinality(p_value), 0)
     OR v_n <> coalesce(cardinality(p_at), 0) THEN
    RAISE EXCEPTION 'intel_pattern_cohorts: the four arrays differ in length' USING ERRCODE = '22023'; END IF;
  -- Refused, not cut: numbers over a part of the reports would look like numbers over all of them.
  IF v_n > 200000 THEN
    RAISE EXCEPTION 'intel_pattern_cohorts: % reports in one call, at most 200000', v_n USING ERRCODE = '54000'; END IF;

  WITH report AS (
    SELECT r.grp, r.contributor, r.val, r.at, (r.at AT TIME ZONE 'UTC')::date AS day
      FROM unnest(p_group, p_contributor, p_value, p_at) AS r(grp, contributor, val, at)
  ), person AS (
    -- Both shapes of 3310: an account id as it was stored before 3002, and an id of each week that still has a pepper.
    SELECT c.user_id AS stored, c.user_id AS account
      FROM public.intel_contribution_consent c
     WHERE c.enabled = true AND c.withdrawn_at IS NULL
    UNION ALL
    SELECT public.intel_contributor_token_for_pepper(c.user_id, p.epoch, p.pepper), c.user_id
      FROM public.intel_contribution_consent c CROSS JOIN public.intel_contributor_pepper p
     WHERE c.enabled = true AND c.withdrawn_at IS NULL
  ), seen AS MATERIALIZED (
    SELECT r.grp, r.val, r.at, r.day, q.account FROM report r JOIN person q ON q.stored = r.contributor
  ), cohort AS (
    SELECT s.grp, count(DISTINCT s.account) AS people, count(DISTINCT (s.account, s.day)) AS visits,
           count(*) AS reports, count(DISTINCT s.day) AS days
      FROM seen s GROUP BY s.grp HAVING count(DISTINCT s.account) >= 15
  ), vote AS (
    SELECT DISTINCT ON (s.grp, s.account) s.grp, s.val FROM seen s ORDER BY s.grp, s.account, s.at DESC, s.val
  ), winner AS (
    SELECT DISTINCT ON (v.grp) v.grp, v.val, count(*) AS votes FROM vote v GROUP BY v.grp, v.val
     ORDER BY v.grp, count(*) DESC, v.val
  )
  SELECT array_agg(ARRAY[c.grp, c.people, c.visits, c.reports, c.days, w.val, w.votes]::integer[] ORDER BY c.grp)
    INTO v_out FROM cohort c JOIN winner w ON w.grp = c.grp;
  RETURN coalesce(v_out, ARRAY[]::integer[]);
END;
$fn$;

REVOKE ALL ON FUNCTION public.intel_pattern_cohorts(integer[], uuid[], integer[], timestamptz[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.intel_pattern_cohorts(integer[], uuid[], integer[], timestamptz[]) TO service_role;
COMMENT ON FUNCTION public.intel_pattern_cohorts(integer[], uuid[], integer[], timestamptz[]) IS
  '4424: for groups of reports, how many consenting people, visits, reports and days they hold and which value most people reported last. Numbers only, and none for a group with fewer than 15 people. For the nightly pattern job (api-server lib/intelPatternScheduler.ts); service_role only.';

DO $post$
DECLARE
  fn regprocedure := 'public.intel_pattern_cohorts(integer[], uuid[], integer[], timestamptz[])'::regprocedure;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_proc WHERE oid = fn AND prorettype = 'integer[]'::regtype AND prosecdef AND provolatile = 's') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4424): the function must return integer[], run as its owner and only read'; END IF;
  IF has_function_privilege('anon', fn, 'EXECUTE') OR has_function_privilege('authenticated', fn, 'EXECUTE')
     OR NOT has_function_privilege('service_role', fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4424): only service_role may call the function'; END IF;
  IF has_table_privilege('service_role', 'public.intel_contributor_pepper', 'SELECT') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4424): service_role can read the peppers of 3002'; END IF;
  -- Fifteen ids that belong to nobody are nobody.
  IF public.intel_pattern_cohorts(array_fill(1, ARRAY[15]), ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 15)),
       array_fill(0, ARRAY[15]), array_fill(now(), ARRAY[15])) <> ARRAY[]::integer[] THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4424): unknown ids were counted as people'; END IF;
END $post$;
COMMIT;
