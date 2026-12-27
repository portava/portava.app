-- Gives the receipt of 4428 back and changes nothing else. The reviews it ended stay ended: no approval is given back.
-- Use it before 4330 is rolled back, so that the planner runs 4428 again once 4330 and 4391 are installed again.
-- After that 4428 may only run while Roam has stayed paused since: it also ends reviews made after a withdrawal.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pause$ BEGIN
  IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE) THEN
    RAISE EXCEPTION 'Pause the Roam owner before rollback';
  END IF;
END $pause$;
DELETE FROM public.schema_migration_ledger WHERE filename='4428_roam_retirement_reconciliation.sql';
COMMIT;
