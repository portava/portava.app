-- Undoes 4442_trip_return_chat_recovery.sql, and nothing else. Run it before the rollback of 4329.
-- Chats it opened stay open, with the interval they were given. Afterwards an acceptance made while the
-- protection is off leaves the chat closed again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.resume_trip_chats_after_protection()'))
     IS DISTINCT FROM '2a2cef27ab2b80b927f7f7a3d9efc563' THEN
    RAISE EXCEPTION 'resume_trip_chats_after_protection is not the 4442 body';
  END IF;
END
$guard$;
DROP TRIGGER resume_trip_chats_after_protection ON public.feature_flags;
DROP FUNCTION public.resume_trip_chats_after_protection();
DELETE FROM public.schema_migration_ledger WHERE filename='4442_trip_return_chat_recovery.sql';
COMMIT;
