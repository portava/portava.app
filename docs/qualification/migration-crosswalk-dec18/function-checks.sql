-- function-checks.sql: statements that drop, or add back, every CHECK constraint that
-- calls a function of ours. psql -v verb=drop|add. It only prints them.
SELECT CASE :'verb'
  WHEN 'drop' THEN format('ALTER TABLE %s DROP CONSTRAINT %I;', c.conrelid::regclass, c.conname)
  ELSE format('ALTER TABLE %s ADD CONSTRAINT %I %s;', c.conrelid::regclass, c.conname, pg_get_constraintdef(c.oid)) END
FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
WHERE c.contype = 'c' AND c.conrelid <> 0 AND c.coninhcount = 0 AND n.nspname IN ('public', 'authz')
  AND EXISTS (SELECT FROM pg_depend d JOIN pg_proc p ON p.oid = d.refobjid
    WHERE d.classid = 'pg_constraint'::regclass AND d.objid = c.oid AND d.refclassid = 'pg_proc'::regclass AND p.pronamespace <> 'pg_catalog'::regnamespace)
ORDER BY c.conrelid::regclass::text, c.conname;
