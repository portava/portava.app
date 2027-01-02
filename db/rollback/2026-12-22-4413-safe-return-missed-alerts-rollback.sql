-- Stop new timer and manual trigger writes, drain alerts, then stop workers.
-- Restore the previous application before resuming writers.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.safe_return_sessions, public.safe_return_pending_alerts IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM public.safe_return_pending_alerts) THEN
    RAISE EXCEPTION 'Drain pending Safe Return alerts before rollback';
  END IF;
END
$guard$;
DROP TRIGGER safe_return_capture_miss ON public.safe_return_sessions;
DROP FUNCTION public.capture_safe_return_miss();
DROP TABLE public.safe_return_pending_alerts;
DELETE FROM public.schema_migration_ledger WHERE filename='4413_safe_return_missed_alerts.sql';
NOTIFY pgrst,'reload schema';
COMMIT;
