-- Owner decision, 27 December 2026 (roadmap line 342): the server sends the two layover return reminders, 30 minutes
-- before the certified return time and at it. The phone keeps its own alerts as a backup.
--
--   notification_devices.layover_return_reminders_capable boolean NULL
--     What the app that last registered this address reported: it knows the server's timed reminders, sets its own alert
--     under the same name and takes it back when the server's arrives. NULL (an older app, or one that has not registered
--     since) and false: that phone gets no timed push and keeps warning by itself, as until now. Every registration
--     writes it, so an older app that is installed again clears it.
--     Written only by the server (POST /me/devices). RLS and grants of 0062 stay: a client reads its own rows only.
--   feature_flags layover_server_return_reminders_enabled, seeded FALSE. Nothing is sent until somebody switches it on.
--
-- No row is changed. The notices are the record of what was sent; there is no new table.
-- Applied nowhere. A server without this file registers phones as before; with the flag off it asks for nothing here.
-- Rollback: db/rollback/2026-12-27-4462-layover-server-return-reminders-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regclass('public.notification_devices') IS NULL OR to_regclass('public.feature_flags') IS NULL THEN
    RAISE EXCEPTION 'install 0062 and the feature flags first';
  END IF;
  IF EXISTS (SELECT FROM public.feature_flags WHERE flag='layover_server_return_reminders_enabled') THEN
    RAISE EXCEPTION 'the switch of the server''s layover return reminders is there already';
  END IF;
END
$guard$;

ALTER TABLE public.notification_devices ADD COLUMN layover_return_reminders_capable boolean;
COMMENT ON COLUMN public.notification_devices.layover_return_reminders_capable IS
  'Whether the app that last registered this address knows the server''s timed layover return reminders (true/false); NULL = not reported (an older app): it warns by itself and gets no timed push. Written by the server at POST /me/devices.';

INSERT INTO public.feature_flags(flag,enabled,description) VALUES ('layover_server_return_reminders_enabled',false,
  '4462: the server sends the two timed layover return reminders. Off: only the phones'' own alerts.');

DO $post$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.notification_devices'::regclass AND attname='layover_return_reminders_capable'
      AND atttypid='boolean'::regtype AND NOT attnotnull AND NOT atthasdef AND NOT attisdropped) THEN
    RAISE EXCEPTION 'layover_return_reminders_capable must be a boolean that may be NULL and has no default';
  END IF;
  IF (SELECT enabled FROM public.feature_flags WHERE flag='layover_server_return_reminders_enabled') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'the switch must start off';
  END IF;
END
$post$;
COMMIT;
