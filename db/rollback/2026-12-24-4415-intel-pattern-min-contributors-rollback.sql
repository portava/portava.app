-- Rollback of 4415_intel_pattern_min_contributors.sql. Removes the additional
-- minimum; the CHECK of 2279 was never touched. No row changes, and both readers
-- keep withholding a pattern with fewer than 15 people behind it.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.intel_historical_patterns
  DROP CONSTRAINT IF EXISTS intel_historical_patterns_min_contributors;

-- Clear only this receipt in the same transaction so a later replay can reinstall it.
DO $$ BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4415_intel_pattern_min_contributors.sql';
  END IF;
END $$;
COMMIT;
