-- Undoes 4450_safe_return_share_end_time.sql: the database takes a location share without an end time again.
-- It can run at any time, in any order with 4451 and 4452, and loses nothing. The shares that 4450 stopped stay
-- stopped, and their events stay: nobody agreed to open them again. The server still refuses a share without an end.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='public.safe_return_live_shares'::regclass
      AND conname='safe_return_live_shares_active_has_end')
     IS DISTINCT FROM 'CHECK (((status <> ''active''::text) OR (expires_at IS NOT NULL)))' THEN
    RAISE EXCEPTION 'the check on the end time of a location share is not the 4450 one';
  END IF;
END
$guard$;
ALTER TABLE public.safe_return_live_shares DROP CONSTRAINT safe_return_live_shares_active_has_end;
DELETE FROM public.schema_migration_ledger WHERE filename='4450_safe_return_share_end_time.sql';
COMMIT;
