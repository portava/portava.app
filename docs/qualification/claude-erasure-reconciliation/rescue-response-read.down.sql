-- Undoes migrations/4397_rescue_response_deletion_read.sql. It removes one read
-- and no data. Accounts with a Buddy profile can then not be deleted: a deletion
-- stops before the claim, with nothing erased.
BEGIN;
REVOKE SELECT (buddy) ON public.rab_rescue_responses FROM service_role;
DO $$ BEGIN
  IF has_any_column_privilege('service_role','public.rab_rescue_responses','SELECT')
  THEN RAISE EXCEPTION 'rab_rescue_responses is still readable'; END IF;
  -- With its receipt left behind, the migration runner would never bring it back.
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4397_rescue_response_deletion_read.sql';
  END IF;
END $$;
COMMIT;
