-- Puts back the minimums of 2279, which 4425_intel_pattern_min_contributors.sql raised to 15 contributors for every kind. Every
-- row stored under 4425 meets them. The readers go on withholding a pattern with fewer than 15 people.
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.intel_historical_patterns DROP CONSTRAINT IF EXISTS intel_historical_patterns_min_cohort;
ALTER TABLE public.intel_historical_patterns ADD CONSTRAINT intel_historical_patterns_min_cohort CHECK (
  is_invalidation OR (
    CASE pattern_kind
      WHEN 'typical_crowd_by_weekday_hour' THEN cohort_size >= 8  AND distinct_dates >= 4
      WHEN 'peak_arrival_time'             THEN cohort_size >= 12 AND distinct_dates >= 6
      WHEN 'typical_crowd_mix'             THEN cohort_size >= 15 AND distinct_contributors >= 5
      WHEN 'recurring_queue'               THEN cohort_size >= 10 AND distinct_dates >= 5
      WHEN 'venue_to_venue_movement'       THEN distinct_contributors >= 15 AND distinct_dates >= 4
      ELSE false
    END
  )
);
COMMIT;
