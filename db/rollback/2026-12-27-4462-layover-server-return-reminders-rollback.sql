-- Rollback of artifacts/api-server/src/migrations/4462_layover_server_return_reminders.sql.
--
-- Lost: what each app reported about the server's timed reminders. It is reported again with the next registration.
-- No address and no notice is removed. It refuses while the switch is on: switch it off first, wait two minutes for the
-- last pass, then run this. The phones' own alerts are not touched by any of it.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM public.feature_flags WHERE flag='layover_server_return_reminders_enabled' AND enabled) THEN
    RAISE EXCEPTION 'switch layover_server_return_reminders_enabled off first';
  END IF;
END
$guard$;

DELETE FROM public.feature_flags WHERE flag='layover_server_return_reminders_enabled';
ALTER TABLE public.notification_devices DROP COLUMN IF EXISTS layover_return_reminders_capable;

DO $post$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4462_layover_server_return_reminders.sql';
  END IF;
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.notification_devices'::regclass AND attname='layover_return_reminders_capable' AND NOT attisdropped)
     OR EXISTS (SELECT FROM public.feature_flags WHERE flag='layover_server_return_reminders_enabled') THEN
    RAISE EXCEPTION 'the rollback of 4462 left something behind';
  END IF;
END
$post$;
COMMIT;
