-- Drain reviewed starts before reverting the API. Leave all receipts in place.
BEGIN;
SET LOCAL lock_timeout='3s';
DROP FUNCTION public.start_reviewed_safe_return(uuid,uuid,jsonb,jsonb,timestamptz);
DELETE FROM public.schema_migration_ledger WHERE filename='4361_safe_return_reviewed_start.sql';
NOTIFY pgrst,'reload schema';
COMMIT;
