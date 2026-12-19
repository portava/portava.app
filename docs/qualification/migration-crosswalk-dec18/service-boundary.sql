-- service-boundary.sql: what in the database needs the server role to hold the privileges that
-- PR 827 takes away. check-service-boundary.mjs runs this on every finished replay.
-- PostgreSQL checks a table privilege against the role that is running. So only code that runs
-- as its caller can need one of these: a function without SECURITY DEFINER that the server role
-- may call, a trigger function of that kind, a view with security_invoker, or a policy. A
-- SECURITY DEFINER function uses its owner's privileges, so its owner must hold them.
-- Reads the catalog only. One line per dependant: kind, object, table, how it runs.
WITH limited(rel) AS (VALUES ('discovery_admin_audit_events'), ('recommendations'), ('discovery_shadow_serves'), ('creator_rule_versions'), ('ranking_debug_samples')),
code AS (
  SELECT p.oid, p.oid::regprocedure::text AS name, p.prosecdef, p.proowner, l.rel,
    has_function_privilege('service_role', p.oid, 'EXECUTE') AND has_schema_privilege('service_role', p.pronamespace, 'USAGE') AS callable,
    EXISTS (SELECT FROM pg_trigger t WHERE t.tgfoid = p.oid AND NOT t.tgisinternal) AS fires
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace CROSS JOIN limited l
  WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'crosswalk') AND n.nspname NOT LIKE 'pg_temp%' AND p.prolang IN (SELECT oid FROM pg_language WHERE lanname IN ('sql', 'plpgsql'))
    AND regexp_replace(regexp_replace(pg_get_functiondef(p.oid), '/\*.*?\*/', '', 'g'), '--[^\n]*', '', 'g') ~ ('\m' || l.rel || '\M')
)
SELECT 'function', name, rel, CASE WHEN callable THEN 'runs as the caller, and the server role may call it' ELSE 'trigger that runs as the writer' END FROM code WHERE NOT prosecdef AND (callable OR fires)
UNION ALL
SELECT 'function', name, rel, 'runs as its owner, who may not read the table' FROM code WHERE prosecdef AND NOT has_table_privilege(proowner, ('public.' || rel)::regclass, 'SELECT')
UNION ALL
SELECT DISTINCT 'view', v.oid::regclass::text, l.rel, 'reads with the privileges of whoever asks'
  FROM limited l JOIN pg_depend d ON d.refobjid = ('public.' || l.rel)::regclass AND d.refclassid = 'pg_class'::regclass AND d.classid = 'pg_rewrite'::regclass
  JOIN pg_rewrite r ON r.oid = d.objid JOIN pg_class v ON v.oid = r.ev_class AND v.relkind = 'v'
  WHERE EXISTS (SELECT FROM unnest(v.reloptions) o WHERE o ~* '^security_invoker=(true|on|1|yes)$') OR NOT has_table_privilege(v.relowner, d.refobjid, 'SELECT')
UNION ALL
SELECT DISTINCT 'policy', format('%s on %s', p.polname, p.polrelid::regclass), l.rel, 'evaluated as whoever reads the table'
  FROM limited l JOIN pg_depend d ON d.refobjid = ('public.' || l.rel)::regclass AND d.refclassid = 'pg_class'::regclass AND d.classid = 'pg_policy'::regclass
  JOIN pg_policy p ON p.oid = d.objid WHERE p.polrelid <> ('public.' || l.rel)::regclass
UNION ALL
SELECT 'scheduled job', coalesce(j.jobname, j.jobid::text), l.rel, 'runs as ' || j.username FROM cron.job j CROSS JOIN limited l WHERE j.command ~ ('\m' || l.rel || '\M') AND NOT has_table_privilege(j.username, 'public.' || l.rel, 'SELECT')
ORDER BY 1, 2, 3;
