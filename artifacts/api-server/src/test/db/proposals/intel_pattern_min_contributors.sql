-- intel_pattern_min_contributors.sql: a proposal without a number. The owner decides whether it gets one.
--
-- A typical pattern is stored only when at least 15 people are behind it.
--
-- 2279 asks for visits and dates. For three of its five kinds it asks for no
-- number of people, and for the crowd mix for 5. Both readers withhold a pattern
-- below 15 (PRIVACY_THRESHOLD_V1.minUniqueActors), so such a row was never shown.
-- But the table is append-only and account deletion does not reach it: a row
-- about one person's routine would outlive that person's account.
--
-- One more CHECK, next to the one of 2279, which stays as it is:
--   kind                            before           now
--   typical_crowd_by_weekday_hour   0 people         15
--   peak_arrival_time               0 people         15
--   recurring_queue                 0 people         15
--   typical_crowd_mix               5 people         15
--   venue_to_venue_movement         15 people        15 (unchanged)
-- Visits and dates are unchanged. A tombstone is exempt, as in 2279.
--
-- NOT VALID: the rule holds for new rows. The table refuses UPDATE and DELETE, so
-- a row stored before this cannot be repaired here, and readers withhold it.
--
-- ORDER. Apply this after the server whose nightly job asks for the same minimum
-- (lib/intelPatternLearning PATTERN_MINIMUMS). An older job stores a whole night
-- in one INSERT, and one row below 15 would make the database refuse all of it.

BEGIN;

DO $pre$
BEGIN
  IF to_regclass('public.intel_historical_patterns') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED: public.intel_historical_patterns does not exist (migration 2279).';
  END IF;
END $pre$;

ALTER TABLE public.intel_historical_patterns
  DROP CONSTRAINT IF EXISTS intel_historical_patterns_min_contributors;
ALTER TABLE public.intel_historical_patterns
  ADD CONSTRAINT intel_historical_patterns_min_contributors
  CHECK (is_invalidation OR distinct_contributors >= 15) NOT VALID;

COMMENT ON CONSTRAINT intel_historical_patterns_min_contributors ON public.intel_historical_patterns IS
  'At least 15 people behind every stored pattern (PRIVACY_THRESHOLD_V1.minUniqueActors). NOT VALID on purpose: rows from before this rule cannot be changed, and readers withhold them.';

DO $post$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.intel_historical_patterns'::regclass
       AND conname = 'intel_historical_patterns_min_contributors'
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%distinct_contributors >= 15%'
  ) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED: the minimum of 15 contributors is not in force';
  END IF;
END $post$;

COMMIT;
