-- Gives the receipt of 4432 back and changes nothing else. The handovers it ended stay ended: the booker hands over again.
-- Use it before 4363 is rolled back, so that the planner runs 4432 again once 4363 and 4391 are installed again.
-- After that 4432 may only run while Roam has stayed paused since: it also ends handovers made under the current rules.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pause$ BEGIN
  IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE) THEN
    RAISE EXCEPTION 'Pause the Roam owner before rollback';
  END IF;
END $pause$;
DELETE FROM public.schema_migration_ledger WHERE filename='4432_roam_fresh_handover.sql';
COMMIT;
