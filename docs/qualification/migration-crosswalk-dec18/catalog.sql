-- catalog.sql: one line per catalog fact, for comparing disposable databases.
-- Read-only. Run with: psql -X -q -At -v full=true|false -f catalog.sql
-- Output columns: kind, key, definition (definition is an md5 when full=false).
-- Extension-owned objects are left out: they come from the image, not a migration.
\set ON_ERROR_STOP on
SET default_transaction_read_only = on;
SET search_path = pg_catalog;
COPY (
WITH ns AS (
  SELECT oid, nspname, nspacl, nspowner FROM pg_namespace
  WHERE nspname !~ '^pg_' AND nspname NOT IN ('information_schema','extensions','crosswalk','topology','tiger','tiger_data')
), ext AS (
  SELECT classid, objid FROM pg_depend WHERE deptype = 'e'
), rel AS (
  SELECT c.*, n.nspname, format('%I.%I', n.nspname, c.relname) AS fq
  FROM pg_class c JOIN ns n ON n.oid = c.relnamespace
  WHERE NOT EXISTS (SELECT 1 FROM ext WHERE classid = 'pg_class'::regclass AND objid = c.oid)
), fn AS (
  SELECT p.*, n.nspname, format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) AS fq
  FROM pg_proc p JOIN ns n ON n.oid = p.pronamespace
  WHERE p.prokind IN ('f','p') AND NOT EXISTS (SELECT 1 FROM ext WHERE classid = 'pg_proc'::regclass AND objid = p.oid)
), grantee AS (
  SELECT 0::oid AS oid, 'PUBLIC'::text AS name UNION ALL SELECT oid, rolname::text FROM pg_roles
), facts(kind, key, def) AS (
  -- The cast matters: without it UNION types def as name and cuts every definition at 63 bytes.
  SELECT 'schema', nspname::text, pg_get_userbyid(nspowner)::text FROM ns
  UNION ALL
  SELECT CASE relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'matview' WHEN 'S' THEN 'sequence' ELSE 'table' END, fq,
         CASE WHEN relkind IN ('v','m') THEN pg_get_viewdef(oid) ELSE relkind::text || relpersistence::text END
         || E'\nowner=' || pg_get_userbyid(relowner) || ' options=' || coalesce(array_to_string(reloptions, ','), '')
  FROM rel WHERE relkind IN ('r','p','v','m','S','f')
  UNION ALL
  SELECT 'rls', fq, format('enabled=%s forced=%s', relrowsecurity, relforcerowsecurity) FROM rel WHERE relkind IN ('r','p')
  UNION ALL
  SELECT 'column', r.fq || '.' || quote_ident(a.attname),
         format('%s notnull=%s default=%s generated=%s identity=%s', format_type(a.atttypid, a.atttypmod), a.attnotnull,
                coalesce(pg_get_expr(d.adbin, d.adrelid), ''), a.attgenerated, a.attidentity)
  FROM rel r JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped
  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE r.relkind IN ('r','p','v','m','f')
  UNION ALL
  SELECT 'column-order', r.fq, string_agg(quote_ident(a.attname), ',' ORDER BY a.attnum)
  FROM rel r JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped
  WHERE r.relkind IN ('r','p') GROUP BY r.fq
  UNION ALL
  SELECT 'constraint', r.fq || '.' || quote_ident(k.conname), pg_get_constraintdef(k.oid) || ' validated=' || k.convalidated
  FROM pg_constraint k JOIN rel r ON r.oid = k.conrelid WHERE k.contype <> 't'
  UNION ALL
  SELECT 'index', format('%I.%I', r.nspname, r.relname), pg_get_indexdef(r.oid) || ' valid=' || i.indisvalid
  FROM rel r JOIN pg_index i ON i.indexrelid = r.oid
  UNION ALL
  SELECT 'trigger', r.fq || '.' || quote_ident(t.tgname), pg_get_triggerdef(t.oid)
  FROM pg_trigger t JOIN rel r ON r.oid = t.tgrelid WHERE NOT t.tgisinternal
  UNION ALL
  SELECT 'trigger-enabled', r.fq || '.' || quote_ident(t.tgname), t.tgenabled::text
  FROM pg_trigger t JOIN rel r ON r.oid = t.tgrelid WHERE NOT t.tgisinternal
  UNION ALL
  SELECT 'policy', r.fq || '.' || quote_ident(p.polname),
         format('cmd=%s permissive=%s roles=%s using=%s check=%s', p.polcmd, p.polpermissive,
                (SELECT string_agg(g.name, ',' ORDER BY g.name) FROM unnest(p.polroles) x JOIN grantee g ON g.oid = x),
                coalesce(pg_get_expr(p.polqual, p.polrelid), ''), coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''))
  FROM pg_policy p JOIN rel r ON r.oid = p.polrelid
  UNION ALL
  SELECT 'function', fq, pg_get_functiondef(oid) || E'\nowner=' || pg_get_userbyid(proowner) FROM fn
  UNION ALL
  SELECT 'enum', format('%I.%I', n.nspname, t.typname), (SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid)
  FROM pg_type t JOIN ns n ON n.oid = t.typnamespace WHERE t.typtype = 'e'
  UNION ALL
  SELECT 'domain', format('%I.%I', n.nspname, t.typname), format_type(t.typbasetype, t.typtypmod) || coalesce((SELECT string_agg(' ' || pg_get_constraintdef(c.oid), '' ORDER BY c.conname) FROM pg_constraint c WHERE c.contypid = t.oid), '')
  FROM pg_type t JOIN ns n ON n.oid = t.typnamespace WHERE t.typtype = 'd' AND NOT EXISTS (SELECT 1 FROM ext WHERE classid = 'pg_type'::regclass AND objid = t.oid)
  UNION ALL
  SELECT 'event-trigger', evtname::text, format('%s %s enabled=%s', evtevent, evtfoid::regproc, evtenabled) FROM pg_event_trigger WHERE evtname NOT LIKE 'crosswalk%'
  UNION ALL
  SELECT 'extension', extname::text, 'installed' FROM pg_extension
  UNION ALL
  SELECT 'publication-table', pubname || ':' || schemaname || '.' || tablename, 'member' FROM pg_publication_tables
  UNION ALL
  SELECT 'comment', r.fq || coalesce('.' || quote_ident(a.attname), ''), d.description
  FROM pg_description d JOIN rel r ON d.classoid = 'pg_class'::regclass AND d.objoid = r.oid
  LEFT JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum = d.objsubid AND d.objsubid > 0
  UNION ALL
  SELECT 'grant-schema', n.nspname || ' TO ' || g.name, string_agg(x.privilege_type || CASE WHEN x.is_grantable THEN '*' ELSE '' END, ',' ORDER BY x.privilege_type)
  FROM ns n, LATERAL aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) x JOIN grantee g ON g.oid = x.grantee GROUP BY 2
  UNION ALL
  SELECT 'grant-relation', r.fq || ' TO ' || g.name, string_agg(x.privilege_type || CASE WHEN x.is_grantable THEN '*' ELSE '' END, ',' ORDER BY x.privilege_type)
  FROM rel r, LATERAL aclexplode(coalesce(r.relacl, acldefault(CASE WHEN r.relkind = 'S' THEN 's' ELSE 'r' END::"char", r.relowner))) x JOIN grantee g ON g.oid = x.grantee
  WHERE r.relkind IN ('r','p','v','m','S','f') GROUP BY 2
  UNION ALL
  SELECT 'grant-column', r.fq || '.' || quote_ident(a.attname) || ' TO ' || g.name, string_agg(x.privilege_type, ',' ORDER BY x.privilege_type)
  FROM rel r JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attacl IS NOT NULL, LATERAL aclexplode(a.attacl) x JOIN grantee g ON g.oid = x.grantee GROUP BY 2
  UNION ALL
  SELECT 'grant-function', f.fq || ' TO ' || g.name, string_agg(x.privilege_type, ',' ORDER BY x.privilege_type)
  FROM fn f, LATERAL aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) x JOIN grantee g ON g.oid = x.grantee GROUP BY 2
  UNION ALL
  SELECT 'default-privileges', format('%s %s %s', pg_get_userbyid(d.defaclrole), coalesce(n.nspname, '*'), d.defaclobjtype), array_to_string(ARRAY(SELECT y::text FROM unnest(d.defaclacl) y ORDER BY 1), ',')
  FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
  UNION ALL
  SELECT 'role', rolname::text, format('login=%s bypassrls=%s inherit=%s super=%s', rolcanlogin, rolbypassrls, rolinherit, rolsuper) FROM pg_roles WHERE rolname !~ '^pg_'
)
SELECT kind, key, CASE WHEN :full THEN def ELSE md5(coalesce(def, '')) END FROM facts ORDER BY kind, key COLLATE "C"
) TO STDOUT;
