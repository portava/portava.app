-- Save the single JSON row with the backup immediately before applying
-- 4075_distribution_stats_classify_enum.sql. Pause writers and DDL first.
-- A different starting definition requires recovery from that target's backup.
SELECT jsonb_build_object(
 'cluster',(SELECT system_identifier::text FROM pg_control_system()),
 'database',current_database(),'captured',clock_timestamp(),
 'table','public.content_distribution_stats'::regclass::oid::text,
 'type','public.underexposure_status_enum'::regtype::oid::text,
 'labels',enum_range(NULL::public.underexposure_status_enum),
 'increment',encode(sha256(convert_to(pg_get_functiondef('public.increment_distribution_stats(text,text,boolean,integer,double precision)'::regprocedure),'UTF8')),'hex'),
 'negative',encode(sha256(convert_to(pg_get_functiondef('public.record_distribution_negative_signal(text,text,integer,double precision)'::regprocedure),'UTF8')),'hex')
) WHERE NOT EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename='4075_distribution_stats_classify_enum.sql');
