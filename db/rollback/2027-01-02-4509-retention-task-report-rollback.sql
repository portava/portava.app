-- Takes 4509 back out. It is a read-only function and holds no data. Run this before the rollback of 4508.
BEGIN;
DO $pre$
BEGIN
  IF to_regprocedure('public.retention_task_report(text,timestamptz,timestamptz)') IS NULL THEN RAISE EXCEPTION '4509 is not installed'; END IF;
END
$pre$;
DROP FUNCTION public.retention_task_report(text,timestamptz,timestamptz);
DELETE FROM public.schema_migration_ledger WHERE filename = '4509_retention_task_report.sql';
NOTIFY pgrst, 'reload schema';
COMMIT;
