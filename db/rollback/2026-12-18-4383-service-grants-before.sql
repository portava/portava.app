-- Before an authorized 4383 apply, with migrations and ACL changes stopped,
-- retain this single JSON result with the backup. Do not reconstruct it later.
-- Requires access to pg_control_system(). Never use 4383 to bypass the
-- migration runner's mixed-history refusal.
WITH targets(rel,priv) AS (VALUES
 ('discovery_shadow_serves','SELECT'), ('creator_rule_versions','INSERT'),
 ('recommendations','SELECT'), ('discovery_admin_audit_events','SELECT')
)
SELECT jsonb_build_object(
 'cluster',(SELECT system_identifier::text FROM pg_control_system()),
 'database',current_database(), 'captured',clock_timestamp(),
 'tables',jsonb_object_agg(t.rel,jsonb_build_object('oid',c.oid::text,'acl',c.relacl::text)))
FROM targets t JOIN pg_class c ON c.oid=('public.'||t.rel)::regclass
HAVING count(*)=4 AND NOT EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename='4383_restore_service_grants.sql');
