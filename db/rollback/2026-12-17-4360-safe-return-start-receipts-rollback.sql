-- Stop new starts and wait for in-flight writes. Leave the publisher running
-- until all pending events are recorded. Then stop it and roll back the worker.
-- Keep original event ids and all receipts. Never synthesize starts on reapply.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.safe_return_sessions, public.safe_return_events,
           public.safe_return_start_receipts IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF to_regprocedure('public.start_reviewed_safe_return(uuid,uuid,jsonb,jsonb,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'Roll back 4361 before removing Safe Return start capture';
  END IF;
  IF EXISTS (SELECT FROM public.safe_return_start_receipts WHERE published_event_id IS NULL) THEN
    RAISE EXCEPTION 'Publish pending Safe Return starts before rollback';
  END IF;
END $guard$;
DROP TRIGGER safe_return_capture_start ON public.safe_return_sessions;
DROP TRIGGER safe_return_lock_start_event ON public.safe_return_events;
DROP TRIGGER safe_return_note_start_event ON public.safe_return_events;
DROP FUNCTION public.publish_safe_return_starts();
DROP FUNCTION public.bind_safe_return_start_event();
DROP FUNCTION public.capture_safe_return_start();
DELETE FROM public.schema_migration_ledger WHERE filename='4360_safe_return_start_receipts.sql';
NOTIFY pgrst,'reload schema';
COMMIT;
