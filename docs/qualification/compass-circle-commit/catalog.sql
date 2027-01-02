-- Run read-only only after confirming the project, environment and revision.
-- All rows are deployment metadata. Never include resident memory text.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog;
SELECT current_database(), current_setting('server_version_num'), transaction_timestamp();
SELECT filename,checksum,applied_at FROM public.schema_migration_ledger
  WHERE filename LIKE '4367\_%' OR filename LIKE '2161\_%' OR filename LIKE '3910\_%'
  ORDER BY filename;
SELECT filename,checksum,applied_at FROM public.schema_migration_ledger
  ORDER BY applied_at DESC,filename DESC LIMIT 1;
WITH required(signature) AS (VALUES ('public.compass_commit_memory(uuid,timestamptz,jsonb,uuid,jsonb,integer)'))
SELECT r.signature,pg_get_userbyid(p.proowner) AS owner,pg_get_function_arguments(p.oid) AS arguments,
  p.prorettype::regtype AS result,p.provolatile,p.prosecdef,p.proconfig,
  has_function_privilege('anon',p.oid,'EXECUTE') AS anon,
  has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated,
  has_function_privilege('service_role',p.oid,'EXECUTE') AS service_role,
  encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') AS definition_sha256
FROM required r LEFT JOIN pg_proc p ON p.oid=to_regprocedure(r.signature);
SELECT c.oid::regclass,pg_get_userbyid(c.relowner) AS owner,c.relrowsecurity,c.relforcerowsecurity,
  has_table_privilege('service_role',c.oid,'SELECT') AS read,
  has_table_privilege('service_role',c.oid,'UPDATE') AS modify,
  has_table_privilege('service_role',c.oid,'INSERT') AS insert_row,
  has_table_privilege('service_role',c.oid,'DELETE') AS remove_row,
  has_any_column_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE') AS client_columns,
  has_any_column_privilege('anon',c.oid,'SELECT,INSERT,UPDATE') AS anon_columns
FROM pg_class c WHERE c.oid IN ('public.circle_memberships'::regclass,'public.compass_memories'::regclass)
ORDER BY c.relname;
SELECT attrelid::regclass,attname,format_type(atttypid,atttypmod),attnotnull
FROM pg_attribute WHERE attrelid IN ('public.circle_memberships'::regclass,'public.compass_memories'::regclass)
  AND attnum>0 AND NOT attisdropped ORDER BY attrelid::regclass::text,attnum;
SELECT conrelid::regclass,conname,pg_get_constraintdef(oid)
FROM pg_constraint WHERE conrelid IN ('public.circle_memberships'::regclass,'public.compass_memories'::regclass)
ORDER BY conname;
SELECT tgrelid::regclass,tgname,tgenabled,pg_get_triggerdef(oid)
FROM pg_trigger WHERE tgrelid IN ('public.circle_memberships'::regclass,'public.compass_memories'::regclass)
  AND NOT tgisinternal ORDER BY tgname;
COMMIT;
