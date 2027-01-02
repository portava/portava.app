-- Rollback of artifacts/api-server/src/migrations/4501_location_off_time.sql.
--
-- It removes the trigger, its function, and location_off_at and position_asked_at of user_location_state. Positions, cities
-- and permissions stay as they are. The server then goes by updated_at again, so a position can be dropped because a city
-- was picked meanwhile, or removed by an older switch-off.
-- The times are lost: after 4501 is applied again, only who has location switched off then gets one, from updated_at.
-- It refuses when the function is not the text of 4501: a later migration changed it, undo that one first.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE installed text;
BEGIN
  SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure('public.note_location_off()');
  IF installed IS NULL THEN RAISE EXCEPTION '4501 is not installed'; END IF;
  IF installed<>'fa6070917cb948cf5c1ea09ab3b33cd9' THEN
    RAISE EXCEPTION 'note_location_off is not the text of 4501 (found %): undo what changed it later first',installed;
  END IF;
END
$guard$;
DROP TRIGGER note_location_off ON public.user_location_state;
DROP FUNCTION public.note_location_off();
ALTER TABLE public.user_location_state DROP COLUMN location_off_at, DROP COLUMN position_asked_at;
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4501_location_off_time.sql';
  END IF;
END
$receipt$;
NOTIFY pgrst, 'reload schema';
COMMIT;
