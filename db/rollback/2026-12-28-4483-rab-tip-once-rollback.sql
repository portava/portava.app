-- Rollback of artifacts/api-server/src/migrations/4483_rab_tip_once.sql.
--
-- It removes rb_accumulate_booking_tip_once and the list of operations beside each tip. Tips and their totals stay as they
-- are. The server then adds a tip with the function of 2330 again, and one that is sent twice is added twice.
-- The list is lost: after 4483 is applied again, a tip from before is not recognised when it is sent once more.
-- It refuses when the function is not the text of 4483: a later migration changed it, undo that one first.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE installed text;
BEGIN
  SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure('public.rb_accumulate_booking_tip_once(uuid,uuid,numeric,text,text)');
  IF installed IS NULL THEN RAISE EXCEPTION '4483 is not installed'; END IF;
  IF installed<>'bd2c3cceada0b0fd53b46c456f7e2ae2' THEN
    RAISE EXCEPTION 'rb_accumulate_booking_tip_once is not the text of 4483 (found %): undo what changed it later first',installed;
  END IF;
END
$guard$;
DROP FUNCTION public.rb_accumulate_booking_tip_once(uuid,uuid,numeric,text,text);
ALTER TABLE public.rent_buddy_tips DROP COLUMN applied_operations;
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4483_rab_tip_once.sql';
  END IF;
END
$receipt$;
NOTIFY pgrst, 'reload schema';
COMMIT;
