-- Run through schema_gate.py. Every result below sees the same catalog and ledger.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
-- Refuse an incomplete result if a metadata SELECT would be filtered by RLS.
SET LOCAL row_security = off;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL statement_timeout = '90s';

SELECT jsonb_build_object('identity',jsonb_build_object(
  'database',current_database(),'auditor',current_user,'schema','public',
  'time',transaction_timestamp(),'snapshot',pg_current_snapshot()::text,
  'server',current_setting('server_version'),'read_only',current_setting('transaction_read_only'),
  'isolation',current_setting('transaction_isolation'),
  'tls',coalesce((SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()),false)));

SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL AS provider_ledger,
       to_regclass('public.schema_migration_ledger') IS NOT NULL AS app_ledger \gset
\if :provider_ledger
SELECT jsonb_build_object('provider_migrations',coalesce(jsonb_agg(jsonb_build_object(
 'version',version,'name',name) ORDER BY version COLLATE "C"),'[]'))
FROM supabase_migrations.schema_migrations;
\endif
\if :app_ledger
SELECT jsonb_build_object('app_migrations',coalesce(jsonb_agg(jsonb_build_object(
 'filename',filename,'checksum',checksum,'applied_at',applied_at) ORDER BY filename COLLATE "C"),'[]'))
FROM public.schema_migration_ledger;
\endif

-- Use pg_attribute so a metadata auditor's table SELECT privileges cannot silently
-- filter the visible catalog. Only names and feature-flag booleans leave this query.
WITH relations AS (
 SELECT c.relname,array_agg(a.attname ORDER BY a.attnum) cols
 FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
 WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','f')
 GROUP BY c.relname
), functions AS (
 SELECT DISTINCT p.proname FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
 AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e' AND d.classid='pg_proc'::regclass)
), fields AS (
 SELECT DISTINCT c.relname||'.'||p.proname AS field FROM pg_proc p
 JOIN pg_class c ON c.reltype=p.proargtypes[0] JOIN pg_type t ON t.oid=p.prorettype
 WHERE p.pronamespace='public'::regnamespace AND c.relnamespace=p.pronamespace AND c.relkind IN ('r','p','v','m','f')
 AND p.prokind='f' AND p.pronargs=1 AND NOT p.proretset AND t.typtype IN ('b','d','e') AND p.proargmodes IS NULL
)
SELECT jsonb_build_object('snapshot',jsonb_build_object(
 'tables',(SELECT jsonb_object_agg(relname,cols) FROM relations),
 'functions',(SELECT jsonb_agg(proname ORDER BY proname) FROM functions),
 'computedFields',(SELECT coalesce(jsonb_agg(field ORDER BY field),'[]') FROM fields),
 'enums',(SELECT coalesce(jsonb_agg(typname ORDER BY typname),'[]') FROM pg_type WHERE typnamespace='public'::regnamespace AND typtype='e'),
 'flags',(SELECT coalesce(jsonb_object_agg(flag,enabled),'{}') FROM public.feature_flags),
 'checksums',jsonb_build_object(
 'tables',(SELECT md5(string_agg(relname||':'||md5(array_to_string(cols,',')),E'\n' ORDER BY relname COLLATE "C")) FROM relations),
 'functions',(SELECT md5(string_agg(proname,',' ORDER BY proname COLLATE "C")) FROM functions),
 'flags',(SELECT md5(coalesce(string_agg(flag||'='||enabled::text,',' ORDER BY flag COLLATE "C"),'')) FROM public.feature_flags))));

SELECT jsonb_build_object('roles',jsonb_object_agg(rolname,jsonb_build_object(
 'superuser',rolsuper,'bypass_rls',rolbypassrls,'inherit',rolinherit,
 'schema_usage',has_schema_privilege(oid,'public','USAGE'),
 'memberships',ARRAY(SELECT parent.rolname FROM pg_roles parent
 WHERE pg_has_role(r.oid,parent.oid,'MEMBER') AND parent.oid<>r.oid ORDER BY 1))))
FROM pg_roles r WHERE rolname IN ('anon','authenticated','service_role');

-- Include underlying RAB tables, fee-rate guard, and views exposing their data
-- even when a downstream view lives in a different schema or has a different name.
WITH RECURSIVE scope(oid) AS (
 SELECT c.oid FROM pg_class c WHERE
 (c.relnamespace='public'::regnamespace AND c.relname ~ '^(rab_|rent_buddy_|buddy_reviews$)' AND c.relkind IN ('r','p','m','v','f'))
 OR (c.relkind IN ('m','v') AND EXISTS (
   SELECT FROM pg_rewrite r JOIN pg_depend d ON d.classid='pg_rewrite'::regclass AND d.objid=r.oid
   JOIN pg_proc p ON d.refclassid='pg_proc'::regclass AND d.refobjid=p.oid
   WHERE r.ev_class=c.oid AND p.pronamespace='public'::regnamespace AND p.proname ~ '^(rab_|rent_buddy_)'))
 UNION
 SELECT v.oid FROM scope s JOIN pg_depend d ON d.refclassid='pg_class'::regclass AND d.refobjid=s.oid
 AND d.classid='pg_rewrite'::regclass JOIN pg_rewrite r ON r.oid=d.objid
 JOIN pg_class v ON v.oid=r.ev_class WHERE v.relkind IN ('v','m')
)
SELECT jsonb_build_object('relation',jsonb_build_object(
 'name',format('%I.%I',n.nspname,c.relname),'kind',c.relkind,'owner',pg_get_userbyid(c.relowner),
 'rls',c.relrowsecurity,'force_rls',c.relforcerowsecurity,'options',c.reloptions,
 'schema_grants',(SELECT jsonb_object_agg(role,has_schema_privilege(role,n.oid,'USAGE')) FROM unnest(ARRAY['anon','authenticated','service_role']) role),
 'view',CASE WHEN c.relkind IN ('v','m') THEN pg_get_viewdef(c.oid,false) END,
 'acl',ARRAY(SELECT x::text FROM unnest(coalesce(c.relacl,acldefault('r',c.relowner))) x ORDER BY 1),
 'effective_grants',(SELECT jsonb_object_agg(role,ARRAY(SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','REFERENCES','TRIGGER','TRUNCATE']) p
    WHERE has_table_privilege(role,c.oid,p) ORDER BY p)) FROM unnest(ARRAY['anon','authenticated','service_role']) role),
 'columns',(SELECT jsonb_object_agg(a.attname,jsonb_build_object('type',format_type(a.atttypid,a.atttypmod),
   'not_null',a.attnotnull,'identity',a.attidentity,'generated',a.attgenerated,'default',pg_get_expr(ad.adbin,ad.adrelid),
   'acl',ARRAY(SELECT x::text FROM unnest(a.attacl) x ORDER BY 1),
   'effective',(SELECT jsonb_object_agg(role,ARRAY(SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) p
      WHERE has_column_privilege(role,c.oid,a.attnum,p) ORDER BY p)) FROM unnest(ARRAY['anon','authenticated','service_role']) role)))
   FROM pg_attribute a LEFT JOIN pg_attrdef ad ON ad.adrelid=c.oid AND ad.adnum=a.attnum
   WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),
 'constraints',ARRAY(SELECT conname||':'||convalidated||':'||pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid=c.oid ORDER BY 1),
 'indexes',ARRAY(SELECT indisvalid||':'||indisready||':'||pg_get_indexdef(indexrelid) FROM pg_index WHERE indrelid=c.oid ORDER BY 1),
 'triggers',ARRAY(SELECT tgenabled::text||':'||pg_get_triggerdef(oid)||':'||md5(pg_get_functiondef(tgfoid)) FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal ORDER BY 1),
 'policies',(SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY policyname),'[]') FROM pg_policies p WHERE p.schemaname=n.nspname AND p.tablename=c.relname)
)) FROM scope s JOIN pg_class c USING(oid) JOIN pg_namespace n ON n.oid=c.relnamespace ORDER BY n.nspname,c.relname;

SELECT jsonb_build_object('routine',jsonb_build_object(
 'name','public.'||quote_ident(p.proname),'arguments',pg_get_function_identity_arguments(p.oid),
 'signature',p.oid::regprocedure::text,'result',pg_get_function_result(p.oid),'kind',p.prokind,
 'definition',pg_get_functiondef(p.oid),'owner',pg_get_userbyid(p.proowner),'security_definer',p.prosecdef,
 'acl',ARRAY(SELECT x::text FROM unnest(coalesce(p.proacl,acldefault('f',p.proowner))) x ORDER BY 1),
 'effective_execute',(SELECT jsonb_object_agg(role,has_function_privilege(role,p.oid,'EXECUTE')) FROM unnest(ARRAY['anon','authenticated','service_role']) role)
)) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind IN ('f','p')
 AND p.proname ~ '^(rab_|rent_buddy_|buddy_reviews$)' ORDER BY p.oid::regprocedure::text;
-- Configuration count only. No traveler, settlement, consent or booking rows.
SELECT to_regclass('public.rab_rescue_policies') IS NOT NULL AS policies_present \gset
\if :policies_present
SELECT jsonb_build_object('live_policy_rows',count(*)) FROM public.rab_rescue_policies WHERE policy_code='rab-rescue-v1.0';
\endif
ROLLBACK;
