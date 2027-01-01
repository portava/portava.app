-- #322. Install before the Safe Return cancellation API change.
-- A client can have submitted its UPDATE before expiry and waited on a row lock.
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE FUNCTION public.guard_safe_return_cancellation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $fn$
BEGIN
  -- BEFORE ROW runs after the row lock. now() and statement_timestamp()
  -- can both predate the wait. Use the stored deadline, never a submitted one.
  IF clock_timestamp() >= OLD.timer_end_at THEN
    RETURN NULL; -- zero updated rows, same result as a failed API predicate
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.guard_safe_return_cancellation() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER safe_return_cancel_before_deadline
  BEFORE UPDATE OF status ON public.safe_return_sessions
  FOR EACH ROW WHEN (OLD.status = 'active' AND NEW.status = 'cancelled' AND OLD.timer_end_at IS NOT NULL)
  EXECUTE FUNCTION public.guard_safe_return_cancellation();
COMMIT;
