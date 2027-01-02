-- Rollback of artifacts/api-server/src/migrations/4490_layover_departure_with_its_report.sql.
--
-- The server may run on: without the function it stores the new departure first and the report of it afterwards, as it does
-- before 4490. The fault comes back with this: a delay that is reported again while its first report is not stored yet, or
-- never was, can be counted as no delay. It refuses when the function is no longer the text of 4490: a later migration
-- changed it, undo that one first.
--
-- Rows stay as they are: the reports are of the kind that 4477 and the server store too. Afterwards 4490 can be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE installed text;
BEGIN
  SELECT string_agg(md5(prosrc),',') INTO installed FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='layover_disruption_move';
  IF installed IS NULL THEN RAISE EXCEPTION 'ROLLBACK REFUSED (4490): it is not installed'; END IF;
  IF installed<>'66718bcedc526af1ab3e4038a901a0b8' THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4490): layover_disruption_move is not the text of 4490 (found %)',installed;
  END IF;
END
$guard$;
DROP FUNCTION public.layover_disruption_move(uuid,uuid,uuid,jsonb,jsonb,jsonb);
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4490_layover_departure_with_its_report.sql';
  END IF;
END
$receipt$;
NOTIFY pgrst, 'reload schema';
COMMIT;
