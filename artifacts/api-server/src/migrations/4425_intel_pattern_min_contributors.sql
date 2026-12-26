-- A stored typical pattern has at least 15 people behind it, for every kind. Tested by
-- src/test/db/intelPatternCohorts.db.test.ts. Rollback:
-- db/rollback/2026-12-26-4425-intel-pattern-min-contributors-rollback.sql.
--
-- 2279 checks the smallest cohort of each kind. It asks for 15 contributors for one kind, for 5 for another and for no number
-- for the other three. This asks for 15 for all five (PRIVACY_THRESHOLD_V1.minUniqueActors in lib/intelContracts.ts), as
-- both readers of the table and the nightly job (PATTERN_MINIMUMS in lib/intelPatternLearning.ts) do. The numbers of visits,
-- reports and dates stay as they are. A tombstone needs none of them, as before.
--
-- ORDER: apply this AFTER the server whose job counts with 4424 is deployed and its job has run once. An older job stores the
-- whole night in one INSERT, so one pattern below 15 would make the database refuse all of them. The first check below looks
-- for that: it refuses while the newest row of a scope, stored in the last three days, is a pattern below 15.
--
-- NOT VALID: rows stored before can be below 15, and the table is append-only. No reader shows them, and the job puts a new
-- row or a tombstone over each. Every new row is checked.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
DECLARE v_n bigint;
BEGIN
  IF to_regclass('public.intel_historical_patterns') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4425): public.intel_historical_patterns does not exist (2279)'; END IF;
  IF to_regprocedure('public.intel_pattern_cohorts(integer[], uuid[], integer[], timestamptz[])') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4425): 4424 is not applied, so no job can count the people this asks for'; END IF;
  SELECT count(*) INTO v_n FROM (
    SELECT DISTINCT ON (subject_id, coalesce(zone_id, ''), claim_family, pattern_kind, time_band, dow)
           is_invalidation, distinct_contributors, computed_at
      FROM public.intel_historical_patterns
     ORDER BY subject_id, coalesce(zone_id, ''), claim_family, pattern_kind, time_band, dow, computed_at DESC, is_invalidation DESC
  ) newest WHERE NOT is_invalidation AND distinct_contributors < 15 AND computed_at > now() - interval '3 days';
  IF v_n > 0 THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4425): % scope(s) end in a pattern with fewer than 15 contributors from the last three days', v_n
      USING HINT = 'The pattern job of an older server still writes here. Deploy the one that counts with 4424, let its job run once, and apply this again.';
  END IF;
END $pre$;

ALTER TABLE public.intel_historical_patterns DROP CONSTRAINT IF EXISTS intel_historical_patterns_min_cohort;
ALTER TABLE public.intel_historical_patterns ADD CONSTRAINT intel_historical_patterns_min_cohort CHECK (
  is_invalidation OR (
    distinct_contributors >= 15 AND
    CASE pattern_kind
      WHEN 'typical_crowd_by_weekday_hour' THEN cohort_size >= 8  AND distinct_dates >= 4
      WHEN 'peak_arrival_time'             THEN cohort_size >= 12 AND distinct_dates >= 6
      WHEN 'typical_crowd_mix'             THEN cohort_size >= 15
      WHEN 'recurring_queue'               THEN cohort_size >= 10 AND distinct_dates >= 5
      WHEN 'venue_to_venue_movement'       THEN distinct_dates >= 4
      ELSE false
    END
  )
) NOT VALID;
COMMENT ON CONSTRAINT intel_historical_patterns_min_cohort ON public.intel_historical_patterns IS
  '4425: at least 15 contributors for every kind, beside the cohorts and dates of 2279. NOT VALID, because older rows may be below and cannot be changed.';

DO $post$
BEGIN
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.intel_historical_patterns'::regclass
        AND conname = 'intel_historical_patterns_min_cohort' AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%distinct_contributors >= 15%') <> 1 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4425): the minimum of 15 contributors is not in place'; END IF;
END $post$;
COMMIT;
