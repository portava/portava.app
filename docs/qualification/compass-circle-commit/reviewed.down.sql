-- Disposable replay.mjs fixture only. A deployed target requires the guarded
-- db/rollback/2026-12-18-4367-compass-memory-commit-rollback.sql script.
BEGIN;
DO $fixture$
BEGIN
  IF current_setting('rumazi.compass_disposable_replay', true) IS DISTINCT FROM 'on'
     OR EXISTS (SELECT FROM public.schema_migration_ledger) THEN
    RAISE EXCEPTION 'Requires the disposable Compass replay with an empty ledger';
  END IF;
END
$fixture$;
DROP FUNCTION public.compass_commit_memory(uuid,timestamptz,jsonb,uuid,jsonb,integer);
COMMIT;
