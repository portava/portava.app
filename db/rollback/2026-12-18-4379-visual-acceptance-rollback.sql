-- Disable acceptance and drain requests before rollback. Keep all receipts.
-- Without this function the reviewed route must remain unavailable.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP FUNCTION IF EXISTS public.accept_generated_visual(uuid,uuid,text,text,timestamptz);
DELETE FROM public.schema_migration_ledger WHERE filename='4379_visual_acceptance.sql';
COMMIT;
