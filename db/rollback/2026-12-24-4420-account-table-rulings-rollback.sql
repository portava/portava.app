-- Takes back 4420_account_table_rulings.sql: six functions, three tables, one trigger, and the columns that it allowed
-- to be empty. Nothing else. No row that a deletion changed comes back.
--
-- It refuses for three reasons, and then takes back nothing:
-- 1. 4421_account_table_doors.sql is still there. Its doors ask one of these tables.
-- 2. A person who paid for a Trail fare is not gone yet, and a number stands in for them there. Only this file knows whose
--    number it is, and so whether a dispute of that payment has to stop the deletion. It ends with that deletion.
-- 3. A deletion has kept rows without their person. Their column cannot need a person again, and only somebody who decides
--    what happens to those rows can change that. It names the columns.
--
-- A deletion that is running does not keep it from running. That one stops at the next table, before the identity goes,
-- and its next attempt does not start until the file is applied again. A server with an approval does not start a deletion
-- without it either. One without an approval asks for none of this.
--
-- One table holds the numbers that stand in for people whose deletion is not finished. Without it the rest of their rows
-- get another number later. No row can be led back to the person by that.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $close$
DECLARE opened record; empty boolean; kept text[] := '{}';
BEGIN
  IF to_regprocedure('public.account_table_ruling_doors()') IS NOT NULL THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (account_table_rulings): take back account_table_doors.sql first'; END IF;
  IF to_regclass('public.account_table_ruling_opened_columns') IS NULL THEN RETURN; END IF;
  IF EXISTS(SELECT 1 FROM public.account_table_ruling_numbers k JOIN public.trail_fare_instructions g ON g.payer=k.number) THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (account_table_rulings): a deletion is not finished, and its person paid for a Trail fare'
      USING HINT='Finish that deletion first. Without this file nothing asks any more whether the payment is disputed.'; END IF;
  FOR opened IN SELECT o.table_name,o.column_name FROM public.account_table_ruling_opened_columns o
    JOIN pg_attribute a ON a.attrelid=to_regclass(format('public.%I',o.table_name)) AND a.attname=o.column_name AND NOT a.attisdropped ORDER BY 1,2 LOOP
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM public.%I WHERE %I IS NULL)',opened.table_name,opened.column_name) INTO empty;
    IF empty THEN kept := kept||format('%s.%s',opened.table_name,opened.column_name);
    ELSE EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I SET NOT NULL',opened.table_name,opened.column_name); END IF;
  END LOOP;
  IF kept<>'{}' THEN RAISE EXCEPTION 'ROLLBACK REFUSED (account_table_rulings): there are rows without their person in %',array_to_string(kept,', ')
    USING HINT='A deletion kept them. Nothing was taken back. Decide what happens to these rows first, or leave these columns as they are.'; END IF;
END $close$;

DROP TRIGGER IF EXISTS refuse_identity_deletion_while_number_held ON public.user_deletion_requests;
DROP FUNCTION IF EXISTS public.refuse_deletion_while_number_held();
DROP FUNCTION IF EXISTS public.apply_account_table_ruling(uuid,uuid,uuid,text,text,integer);
DROP FUNCTION IF EXISTS public.account_table_rulings_ready(jsonb);
DROP FUNCTION IF EXISTS public.account_table_ruling_sql(text,jsonb);
DROP FUNCTION IF EXISTS public.account_table_ruling_columns(text);
DROP FUNCTION IF EXISTS public.account_table_rulings();
DROP TABLE IF EXISTS public.account_table_ruling_numbers;
DROP TABLE IF EXISTS public.account_table_ruling_now;
DROP TABLE IF EXISTS public.account_table_ruling_opened_columns;
DELETE FROM public.schema_migration_ledger WHERE filename='4420_account_table_rulings.sql';
COMMIT;
