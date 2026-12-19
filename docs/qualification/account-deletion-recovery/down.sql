-- Paired with up.sql. Released rows stay `failed`, which the existing claim owner
-- accepts. Dropping the column loses the unknown marker, so refuse while one is
-- set unless it has been recorded elsewhere first.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $check$
BEGIN
  IF EXISTS(SELECT 1 FROM public.user_deletion_requests WHERE earlier_counts_unknown) THEN
    RAISE EXCEPTION 'receipts with unknown earlier counts exist; record them before removing the marker';
  END IF;
END;$check$;
DROP FUNCTION public.release_interrupted_account_deletion(uuid,uuid,uuid,text);
ALTER TABLE public.user_deletion_requests DROP COLUMN earlier_counts_unknown;
COMMIT;
