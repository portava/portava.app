-- Capture immediately before 4076_place_contributor_stamp_tiers.sql.
-- Keep the result with the backup. Earlier installations may own any of the slugs.
SELECT jsonb_build_object(
 'cluster',(SELECT system_identifier::text FROM pg_control_system()),
 'database',current_database(),'captured',clock_timestamp(),
 'table','public.stamp_definitions'::regclass::oid::text,
 'existing',coalesce(jsonb_object_agg(slug,id),'{}'::jsonb))
FROM public.stamp_definitions
WHERE slug IN ('place_contributor_bronze','place_contributor_silver','place_contributor_gold')
HAVING NOT EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename='4076_place_contributor_stamp_tiers.sql');
