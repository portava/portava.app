-- Undoes 4478_layover_crew_decisions.sql: its two functions.
-- The server that calls them keeps working without them: it looks first and writes afterwards again.
-- AFTER IT the old faults are back when two requests meet: too many members in a crew, two crews for one traveller, or a join
-- into a crew that is just being closed.
--
-- What 4478 did to rows is not undone, and nothing here claims it: the crews it closed had no founder any more and stay
-- closed. No crew and no member is touched here. 4478 can be applied again afterwards.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regprocedure('public.layover_crew_create(uuid,uuid,text,text,text,text,integer,timestamptz)') IS NULL
     OR to_regprocedure('public.layover_crew_join(uuid,uuid,uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4478): it is not installed';
  END IF;
  -- A later file that changed one of these has to be undone first.
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND (proname::text,md5(prosrc)) IN
       (('layover_crew_create','163c2b02d8dc351f16fedfde59836952'),('layover_crew_join','ce0f6cc8a440cafe014205b31e6ac633')))<>2 THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4478): a function is not the text of 4478';
  END IF;
END
$guard$;
DROP FUNCTION public.layover_crew_create(uuid,uuid,text,text,text,text,integer,timestamptz);
DROP FUNCTION public.layover_crew_join(uuid,uuid,uuid,text);
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4478_layover_crew_decisions.sql';
  END IF;
END
$receipt$;
NOTIFY pgrst, 'reload schema';
COMMIT;
