-- Rollback of artifacts/api-server/src/migrations/4485_rab_application_decision.sql.
--
-- It removes rab_decide_application. No row changes: applications, pages and records stay as they are.
-- The server may run on: without the function it writes the decision, the page and the record one after the other, as before.
-- The fault that comes back: when the second or the third write fails, an approval is stored without its page or its record.
-- It refuses when the function is not the text of 4485: a later migration changed it, undo that one first.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE installed text;
BEGIN
  SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure('public.rab_decide_application(uuid,jsonb,jsonb)');
  IF installed IS NULL THEN RAISE EXCEPTION '4485 is not installed'; END IF;
  IF installed<>'5489548ec7d41522c84aa07d578a4321' THEN
    RAISE EXCEPTION 'rab_decide_application is not the text of 4485 (found %): undo what changed it later first',installed;
  END IF;
END
$guard$;
DROP FUNCTION public.rab_decide_application(uuid,jsonb,jsonb);
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4485_rab_application_decision.sql';
  END IF;
END
$receipt$;
NOTIFY pgrst, 'reload schema';
COMMIT;
