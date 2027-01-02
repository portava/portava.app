-- Stop dependent workers and all schema changes. In the same session set
-- rumazi.grant_writers_paused = 'on' and rumazi.grants_before_4383 to the
-- trusted JSON from the paired before script. A missing snapshot is a stop.
-- Only remove grants added by 4383. No CASCADE. Compare all ACLs afterwards.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '2s';
DO $guard$
DECLARE
 prior jsonb := nullif(current_setting('rumazi.grants_before_4383',true),'')::jsonb;
 item record;
 before_acl aclitem[];
BEGIN
 IF current_setting('rumazi.grant_writers_paused',true) IS DISTINCT FROM 'on' THEN
   RAISE EXCEPTION 'Pause dependent workers and schema changes before undoing 4383';
 END IF;
 LOCK TABLE public.schema_migration_ledger IN SHARE ROW EXCLUSIVE MODE NOWAIT;
 LOCK TABLE public.discovery_shadow_serves, public.creator_rule_versions,
   public.recommendations, public.discovery_admin_audit_events IN ACCESS EXCLUSIVE MODE NOWAIT;
 IF prior->>'cluster' IS DISTINCT FROM (SELECT system_identifier::text FROM pg_control_system())
    OR prior->>'database' IS DISTINCT FROM current_database()
    OR NOT EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename='4383_restore_service_grants.sql'
      AND applied_by IN ('ci','manual') AND checksum='17a3c8dae0b25ab3bd9cf30d24d6054b49eed326fd680db2609fbc6f27744728'
      AND applied_at >= (prior->>'captured')::timestamptz) THEN
   RAISE EXCEPTION 'Missing or mismatched 4383 snapshot or receipt';
 END IF;
 FOR item IN SELECT t.rel,t.priv,c.oid,c.relowner,c.relacl FROM (VALUES
   ('discovery_shadow_serves','SELECT'), ('creator_rule_versions','INSERT'),
   ('recommendations','SELECT'), ('discovery_admin_audit_events','SELECT')
 ) t(rel,priv) JOIN pg_class c ON c.oid=('public.'||t.rel)::regclass LOOP
   IF prior->'tables'->item.rel->>'oid' IS DISTINCT FROM item.oid::text
     OR prior->'tables'->item.rel->>'acl' IS NULL OR item.relowner <> current_user::regrole
     OR NOT EXISTS (SELECT FROM aclexplode(item.relacl) a WHERE a.grantee='service_role'::regrole
       AND a.grantor=item.relowner AND a.privilege_type=item.priv) THEN
     RAISE EXCEPTION 'Missing 4383 grant, owner or prior ACL on %',item.rel;
   END IF;
   before_acl := (prior->'tables'->item.rel->>'acl')::aclitem[];
   IF NOT EXISTS (SELECT FROM aclexplode(before_acl) a WHERE a.grantee='service_role'::regrole
     AND a.grantor=item.relowner AND a.privilege_type=item.priv) THEN
     EXECUTE format('REVOKE %s ON TABLE public.%I FROM service_role RESTRICT',item.priv,item.rel);
   END IF;
   IF (SELECT relacl FROM pg_class WHERE oid=item.oid) IS DISTINCT FROM before_acl THEN
     RAISE EXCEPTION '4383 ACL drift on %',item.rel;
   END IF;
 END LOOP;
 DELETE FROM public.schema_migration_ledger WHERE filename='4383_restore_service_grants.sql';
END
$guard$;
COMMIT;
