// On the disposable replay only. Decision D1 leaves 4383 out, so this is for a database
// that already ran it. Rebuild three possible prior states in independent transactions,
// then prove the rollback restores each one.
export function checkGrantRollback(psql, before, migration, script) {
  if (!/^BEGIN;$/m.test(script) || !/\nCOMMIT;\s*$/.test(script))
    throw new Error('unexpected 4383 transaction boundaries');
  const undo = script.replace(/^BEGIN;$/m, '').replace(/\nCOMMIT;\s*$/, '');
  const three = 'GRANT SELECT ON public.recommendations, public.discovery_shadow_serves, public.discovery_admin_audit_events TO service_role;';
  const four = three + ' GRANT INSERT ON public.creator_rule_versions TO service_role;';
  const held = psql(`SELECT count(*) FROM (VALUES ('recommendations','SELECT'),('discovery_shadow_serves','SELECT'),
    ('discovery_admin_audit_events','SELECT'),('creator_rule_versions','INSERT')) t(rel,priv) WHERE has_table_privilege('service_role','public.'||rel,priv);`).trim();
  if (held !== '0') throw new Error(`the replay already holds ${held} of the four privileges`);
  const tryRollback = (prior, change = '') => psql(`BEGIN;
    SET LOCAL rumazi.grant_writers_paused='on';
    DELETE FROM public.schema_migration_ledger WHERE filename='4383_restore_service_grants.sql';
    ${prior}
    CREATE TEMP TABLE saved_grants(snapshot) AS ${before}
    SELECT set_config('rumazi.grants_before_4383',snapshot::text,true) FROM saved_grants;
    ${migration}
    INSERT INTO public.schema_migration_ledger(filename,checksum,applied_at,applied_by)
    VALUES('4383_restore_service_grants.sql','17a3c8dae0b25ab3bd9cf30d24d6054b49eed326fd680db2609fbc6f27744728',clock_timestamp(),'ci');
    ${change}
    ${undo}
    CREATE TEMP TABLE restored_grants(snapshot) AS ${before}
    DO $$ BEGIN
      IF (SELECT count(*) FROM restored_grants) <> 1 OR
         (SELECT snapshot->'tables' FROM restored_grants) IS DISTINCT FROM (SELECT snapshot->'tables' FROM saved_grants)
      THEN RAISE EXCEPTION '4383 left a receipt or changed a prior grant'; END IF;
    END $$;
    ROLLBACK;`);
  for (const prior of ['', three, four]) tryRollback(prior);
  for (const [change, reason] of [
    ["SET LOCAL rumazi.grants_before_4383='';", 'Missing or mismatched 4383 snapshot'],
    ["SET LOCAL rumazi.grant_writers_paused='off';", 'Pause dependent workers'],
    ['REVOKE SELECT ON public.recommendations FROM service_role;', 'Missing 4383 grant'],
    ['REVOKE INSERT ON public.discovery_admin_audit_events FROM service_role;', '4383 ACL drift'],
  ]) {
    try { tryRollback('', change); }
    catch (e) { if (e.message.includes(reason)) continue; throw e; }
    throw new Error(`4383 failed to refuse: ${reason}`);
  }
  console.log('4383: 3 prior access states restored and 4 refusal checks passed');
}
