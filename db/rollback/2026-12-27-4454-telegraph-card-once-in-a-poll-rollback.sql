-- Undoes 4454_telegraph_card_once_in_a_poll.sql and nothing else. No message changes, and one card stays one poll.
-- A card that was switched off between the server's look and its insert can then become a poll again. It loses nothing.
-- To return, apply 4454 again. 4453 does not need 4454: the two can be rolled back in any order.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.check_telegraph_poll_suggestion()'))
     IS DISTINCT FROM 'f3264c89c32193dcbb3fbbf9f669f392' THEN
    RAISE EXCEPTION 'check_telegraph_poll_suggestion is not the 4454 one';
  END IF;
END
$guard$;
DROP TRIGGER check_telegraph_poll_suggestion ON public.messages;
DROP FUNCTION public.check_telegraph_poll_suggestion();
DELETE FROM public.schema_migration_ledger WHERE filename='4454_telegraph_card_once_in_a_poll.sql';
COMMIT;
