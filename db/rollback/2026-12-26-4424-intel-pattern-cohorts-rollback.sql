-- Removes the function of 4424_intel_pattern_cohorts.sql. It stored nothing, so nothing is lost. Without it the nightly
-- pattern job writes neither patterns nor tombstones and says so in its log; stored patterns stay visible until their own
-- window has passed. Roll back 4425 first if patterns are to be stored again by a server from before 4424.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP FUNCTION IF EXISTS public.intel_pattern_cohorts(integer[], uuid[], integer[], timestamptz[]);
COMMIT;
