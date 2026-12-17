-- Fixture only. Drain callers first. Never delete receipts or reopen location access.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP FUNCTION IF EXISTS public.safe_return_start_live_share(uuid,uuid,uuid,integer,uuid,uuid,uuid);
DROP INDEX IF EXISTS public.sre_live_share_start_request;
DROP INDEX IF EXISTS public.srls_one_active_per_contact;
COMMIT;
