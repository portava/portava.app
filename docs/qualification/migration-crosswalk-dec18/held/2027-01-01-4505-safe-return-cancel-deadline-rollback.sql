-- #322. Keep the guard during an API rollback. Removing it reopens the lock race.
-- Drain cancellation writes before reverting this file.
-- Take the lock that DROP TRIGGER needs at once. With a weaker one first, a start that has locked its timer and then
-- changes it was ended with "deadlock detected". This way the script holds nothing while it waits. After three seconds
-- it gives up and has changed nothing. Start it again then.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.safe_return_sessions IN ACCESS EXCLUSIVE MODE;
DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.schema_migration_ledger
    WHERE filename='4505_safe_return_cancel_deadline.sql' AND checksum='1ada366044adf2b5104d1ba7890b109bef61c5e46a0695d825d84e72d9790fd1'
  ) OR NOT EXISTS (
    SELECT FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
    WHERE t.tgrelid='public.safe_return_sessions'::regclass
      AND t.tgname='safe_return_cancel_before_deadline' AND NOT t.tgisinternal
      AND t.tgfoid=to_regprocedure('public.guard_safe_return_cancellation()')
      AND t.tgtype=19 AND NOT p.prosecdef AND p.prosrc=$expected$
BEGIN
  -- BEFORE ROW runs after the row lock. now() and statement_timestamp()
  -- can both predate the wait. Use the stored deadline, never a submitted one.
  IF clock_timestamp() >= OLD.timer_end_at THEN
    RETURN NULL; -- zero updated rows, same result as a failed API predicate
  END IF;
  RETURN NEW;
END
$expected$
  ) THEN
    RAISE EXCEPTION 'Refusing rollback, expected 4505 receipt or function missing or changed';
  END IF;
END
$check$;
DROP TRIGGER safe_return_cancel_before_deadline ON public.safe_return_sessions;
DROP FUNCTION public.guard_safe_return_cancellation();
DELETE FROM public.schema_migration_ledger
  WHERE filename='4505_safe_return_cancel_deadline.sql' AND checksum='1ada366044adf2b5104d1ba7890b109bef61c5e46a0695d825d84e72d9790fd1';
COMMIT;
