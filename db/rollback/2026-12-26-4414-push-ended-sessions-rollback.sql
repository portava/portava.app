-- Stop push, retries and registration writers first. Existing session evidence
-- must survive recovery. Restore from the verified backup if any rows use it.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.notification_devices, public.push_retry_queue IN ACCESS EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF current_setting('rumazi.notification_writers_paused', true) IS DISTINCT FROM 'on'
     OR EXISTS (SELECT FROM public.push_retry_queue WHERE status='processing') THEN
    RAISE EXCEPTION '4414 rollback requires paused writers and drained sends';
  END IF;
  IF EXISTS (SELECT FROM public.notification_devices WHERE auth_session_id IS NOT NULL OR auth_session_at IS NOT NULL) THEN
    RAISE EXCEPTION '4414 rollback would discard push session evidence';
  END IF;
  DELETE FROM public.schema_migration_ledger
    WHERE filename='4414_push_ended_sessions.sql'
      AND applied_by IN ('manual','ci')
      AND checksum='f1bebd0e21718da0b1705cf0496b87834c3fdcd1113ceb4d7b2e6a93ab4ced9d';
  IF NOT FOUND THEN RAISE EXCEPTION '4414 receipt missing or different'; END IF;
END
$guard$;
DROP FUNCTION public.auth_sessions_ended(uuid[]);
ALTER TABLE public.notification_devices DROP COLUMN auth_session_id, DROP COLUMN auth_session_at;
NOTIFY pgrst, 'reload schema';
COMMIT;
