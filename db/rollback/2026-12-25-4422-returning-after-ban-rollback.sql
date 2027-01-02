-- Takes 4422_returning_after_ban.sql out again. Every sign, match and check goes with it, and the switch. Trust events, score
-- limits, holds and bans that were made meanwhile stay: they belong to the accounts and can be lifted by the team.
-- Turn `ban_return_enabled` off and wait a minute before, so that no server is in the middle of it.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.feature_flags WHERE flag='ban_return_enabled' AND enabled) THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (returning_after_ban): ban_return_enabled is on. Turn it off first.'; END IF;
END $guard$;
DROP FUNCTION IF EXISTS public.ban_return_bans_to_sign(integer), public.ban_return_accounts_to_check(integer), public.ban_return_forget();
DROP INDEX IF EXISTS public.trust_events_returning_once;
DROP TABLE IF EXISTS public.ban_return_signs, public.ban_return_matches, public.ban_return_checks;
DROP FUNCTION IF EXISTS public.ban_return_sign_lost_account();
DELETE FROM public.feature_flags WHERE flag='ban_return_enabled';
DELETE FROM public.schema_migration_ledger WHERE filename='4422_returning_after_ban.sql';
COMMIT;
