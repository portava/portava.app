-- Undoes migrations/4397_rescue_response_deletion_read.sql. It removes one read
-- and no data. Accounts with a Buddy profile can then not be deleted: a deletion
-- stops before the claim, with nothing erased.
BEGIN;
REVOKE SELECT (buddy) ON public.rab_rescue_responses FROM service_role;
DO $$ BEGIN
  IF has_any_column_privilege('service_role','public.rab_rescue_responses','SELECT')
  THEN RAISE EXCEPTION 'rab_rescue_responses is still readable'; END IF;
END $$;
COMMIT;
